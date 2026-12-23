import asyncio
import logging
import os
import time

# Initialize Sentry as early as possible
try:
    import sentry_sdk
    from sentry_sdk.integrations.fastapi import FastApiIntegration

    sentry_dsn = os.environ.get("SENTRY_DSN")
    if sentry_dsn:
        sentry_sdk.init(
            dsn=sentry_dsn,
            environment=os.environ.get("ENVIRONMENT", "development"),
            integrations=[
                FastApiIntegration(
                    transaction_style="endpoint"
                ),
            ],
            traces_sample_rate=1.0,
        )
except ImportError:
    sentry_sdk = None

import numpy as np
from datetime import datetime, timedelta
from fastapi import FastAPI, HTTPException, Depends, Query, UploadFile, File, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from pydantic import BaseModel, Field
from typing import List, Optional
from app.models.eta_prediction import eta_predictor

from app.models.demand_forecast import (
    predict_demand,
    train_demand_forecast_model,
    rollback_demand_forecast_model,
    FEATURE_NAMES,
)
from app.models.price_prediction import (
    predict_price,
    train_price_model,
    close_weather_resources,
    PriceModelDataUnavailableError,
)
from app.execution import (
    run_inference,
    close_inference_executor,
    close_training_executor,
    run_training_job,
    inference_capacity,
)
from app.models.bilateral_matcher import match_bilateral
from app.models.driver_profit import driver_profit_predictor
from app.models.bin_packing import optimise_packing
from app.models.collaborative_filter import collaborative_filter
from app.models.trust_scorer import trust_scorer
from app.models.deadhead_eliminator import find_return_loads
from app.models.mid_trip_reoptimiser import find_mid_trip_loads
from app.models.ocr_verifier import ocr_verifier
from app.models.base import (
    model_exists,
    get_model_meta,
    get_active_generation,
    get_previous_generation,
    get_generation_meta,
    get_model_lock,
)
from app.models.demand_forecast import MODEL_NAME as DEMAND_MODEL_NAME
from app.models.price_prediction import MODEL_NAME as PRICE_MODEL_NAME
from ml_metrics import metrics_middleware
from routes import register_ml_routers, verify_api_key

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

# Track loaded models for health reporting
loaded_models: set[str] = set()


import os

app = FastAPI(
    title="Truxify ML Engine",
    description="ML prediction service for load matching, pricing, ETA, and route optimization",
    version="1.0.0",
    # Swagger/ReDoc interactive docs are disabled in production.
    docs_url=None if os.environ.get("ENVIRONMENT") == "production" else "/docs",
    redoc_url=None if os.environ.get("ENVIRONMENT") == "production" else "/redoc",
)



# Register all available ML route modules dynamically
registered_routers = register_ml_routers(app)
logger.info("ML routers registered: %s", registered_routers)

# CORS: restrict to known origins — no wildcard "*" to prevent unauthorized cross-origin access
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5000",   # Node.js API development
        "http://127.0.0.1:5000",
        "http://localhost:8000",   # FastAPI itself (browser testing)
        "http://127.0.0.1:8000",
    ],
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["X-API-Key", "Content-Type", "X-Correlation-ID", "x-correlation-id"],
)

@app.middleware("http")
async def correlation_id_middleware(request: Request, call_next):
    correlation_id = request.headers.get("x-correlation-id") or request.headers.get("X-Correlation-ID")
    if correlation_id:
        logger.info(f"Incoming request {request.method} {request.url.path} [correlationId={correlation_id}]")
    else:
        logger.info(f"Incoming request {request.method} {request.url.path}")
    response = await call_next(request)
    if correlation_id:
        response.headers["X-Correlation-ID"] = correlation_id
    return response


app.middleware("http")(metrics_middleware)


@app.on_event("startup")
async def startup_event():
    from app.models.base import preload_all_models

    logger.info("ML Engine starting, pre-loading models...")
    persisted_models = await preload_all_models()
    loaded_models.update(persisted_models)
    if eta_predictor.model is not None:
        loaded_models.add("eta_prediction")
    logger.info(
        "ML Engine startup complete — loaded: %s, inference capacity: %d",
        sorted(loaded_models),
        inference_capacity(),
    )


@app.on_event("shutdown")
async def shutdown_event():
    logger.info("ML Engine shutting down — releasing executors and HTTP clients")
    close_inference_executor()
    close_training_executor()
    close_weather_resources()


# ---------------------------------------------------------------------------
# Schemas — Demand Forecast
# ---------------------------------------------------------------------------

class DemandForecastInput(BaseModel):
    hour: float = Field(..., ge=0, le=23, description="Hour of the day (0-23)")
    day_of_week: float = Field(..., ge=0, le=6, description="Day of week (0=Sunday, 6=Saturday)")
    temperature: float = Field(..., description="Temperature in Celsius")
    precipitation: float = Field(..., ge=0, description="Precipitation in mm")
    historical_volume: float = Field(..., ge=0, description="Historical booking volume")
    nearby_drivers: float = Field(..., ge=0, description="Number of nearby available drivers")


class DemandForecastOutput(BaseModel):
    predicted_demand: float
    model_version: str = "1.0.0"
    feature_names: List[str] = FEATURE_NAMES


# ---------------------------------------------------------------------------
# Schemas — Price Prediction
# ---------------------------------------------------------------------------

class PricePredictInput(BaseModel):
    distance_km: float = Field(..., gt=0, description="Route distance in kilometres")
    cargo_weight_kg: float = Field(..., gt=0, description="Cargo weight in kilograms")
    truck_type: str = Field("medium_truck", description="Type of truck (light_truck, medium_truck, heavy_truck, trailer)")
    route_origin: str = Field("", description="Origin location name")
    route_destination: str = Field("", description="Destination location name")
    hour_of_day: int = Field(12, ge=0, le=23, description="Hour of day (0-23)")
    day_of_week: int = Field(3, ge=0, le=6, description="Day of week (0-6)")
    month: int = Field(6, ge=1, le=12, description="Month (1-12)")
    fuel_price: float = Field(105.0, gt=0, description="Fuel price in INR/L")
    cargo_type: str = Field("general", description="Cargo type (general, perishable, fragile, hazardous, bulk)")


class PricePredictOutput(BaseModel):
    estimated_price: float
    min_price: float
    max_price: float
    currency: str = "INR"


# ---------------------------------------------------------------------------
# Schemas — Bilateral Matcher
# ---------------------------------------------------------------------------

class LoadItem(BaseModel):
    origin_lat: float = Field(..., ge=-90, le=90)
    origin_lng: float = Field(..., ge=-180, le=180)
    dest_lat: float = Field(..., ge=-90, le=90)
    dest_lng: float = Field(..., ge=-180, le=180)
    weight_kg: float = Field(..., gt=0)
    length_m: float = Field(..., gt=0)
    width_m: float = Field(..., gt=0)
    height_m: float = Field(..., gt=0)
    deadline_hours: float = Field(..., gt=0)


class DriverItem(BaseModel):
    current_lat: float = Field(..., ge=-90, le=90)
    current_lng: float = Field(..., ge=-180, le=180)
    max_weight_kg: float = Field(..., gt=0)
    max_length_m: float = Field(..., gt=0)
    max_width_m: float = Field(..., gt=0)
    max_height_m: float = Field(..., gt=0)
    preferred_dest_lat: Optional[float] = Field(None, ge=-90, le=90)
    preferred_dest_lng: Optional[float] = Field(None, ge=-180, le=180)
    rating: float = Field(3.0, ge=1, le=5)


class BilateralMatchInput(BaseModel):
    loads: List[LoadItem]
    drivers: List[DriverItem]


class MatchAssignment(BaseModel):
    load_index: int
    driver_index: int
    match_score: float


class BilateralMatchOutput(BaseModel):
    assignments: List[MatchAssignment]
    unmatched_loads: List[int]
    unmatched_drivers: List[int]


# ---------------------------------------------------------------------------
# Schemas — Driver Profit Predictor
# ---------------------------------------------------------------------------

class DriverProfitInput(BaseModel):
    route_distance: float = Field(..., gt=0, description="Route distance in km")
    fuel_price: float = Field(..., gt=0, description="Fuel price in INR/L")
    toll_estimate: float = Field(..., ge=0, description="Toll estimate in INR")
    truck_mileage: float = Field(..., gt=0, description="Truck mileage in km/L")
    cargo_weight: float = Field(..., gt=0, description="Cargo weight in kg")
    trip_duration: float = Field(..., gt=0, description="Trip duration in hours")


class DriverProfitOutput(BaseModel):
    predicted_profit: float
    confidence_interval: dict
    interval_calibration: dict | None = None


# ---------------------------------------------------------------------------
# Schemas — 3D Bin Packer + VRP
# ---------------------------------------------------------------------------

class PackageItem(BaseModel):
    length: float = Field(..., gt=0)
    width: float = Field(..., gt=0)
    height: float = Field(..., gt=0)
    weight: float = Field(..., gt=0)


class TruckDimensions(BaseModel):
    length: float = Field(..., gt=0)
    width: float = Field(..., gt=0)
    height: float = Field(..., gt=0)
    max_weight: float = Field(..., gt=0)


class DeliveryAddress(BaseModel):
    lat: float = Field(..., ge=-90, le=90)
    lng: float = Field(..., ge=-180, le=180)


class PackingInput(BaseModel):
    packages: List[PackageItem]
    truck: TruckDimensions
    delivery_addresses: List[DeliveryAddress]
    route_start: DeliveryAddress


class PackingOutput(BaseModel):
    packing_arrangement: list
    unpacked_packages: List[int]
    stop_sequence: List[int]
    utilization_pct: float


# ---------------------------------------------------------------------------
# Schemas — Collaborative Filter
# ---------------------------------------------------------------------------

class RecommendLoadsInput(BaseModel):
    user_id: str = Field(..., description="User ID")
    booking_history: List[dict] = Field(default_factory=list)
    rated_drivers: List[dict] = Field(default_factory=list)
    top_n: int = Field(5, ge=1, le=50)


class RecommendTrucksInput(BaseModel):
    user_id: str = Field(..., description="User ID")
    booking_history: List[dict] = Field(default_factory=list)
    rated_loads: List[dict] = Field(default_factory=list)
    top_n: int = Field(5, ge=1, le=50)


class RecommendOutput(BaseModel):
    recommendations: list


# ---------------------------------------------------------------------------
# Trust & Risk Scorer
# ---------------------------------------------------------------------------

class TrustScoreInput(BaseModel):
    cancellation_rate: float = Field(..., ge=0, le=1, description="Cancellation rate (0-1)")
    on_time_pct: float = Field(..., ge=0, le=100, description="On-time delivery percentage")
    avg_rating: float = Field(..., ge=1, le=5, description="Average rating (1-5)")
    dispute_count: int = Field(..., ge=0, description="Number of disputes")
    is_verified: bool = Field(..., description="Whether user is verified")


class TrustScoreOutput(BaseModel):
    trust_score: float
    risk_category: str


# ---------------------------------------------------------------------------
# Deadhead Eliminator
# ---------------------------------------------------------------------------

class LocationPoint(BaseModel):
    lat: float = Field(..., ge=-90, le=90)
    lng: float = Field(..., ge=-180, le=180)


class TruckSpecs(BaseModel):
    max_weight_kg: float = Field(..., gt=0)
    max_length_m: float = Field(..., gt=0)
    max_width_m: float = Field(..., gt=0)
    max_height_m: float = Field(..., gt=0)


class AvailableLoad(BaseModel):
    load_id: str
    origin_lat: float = Field(..., ge=-90, le=90)
    origin_lng: float = Field(..., ge=-180, le=180)
    dest_lat: float = Field(..., ge=-90, le=90)
    dest_lng: float = Field(..., ge=-180, le=180)
    weight_kg: float = Field(..., gt=0)
    length_m: float = Field(..., gt=0)
    width_m: float = Field(..., gt=0)
    height_m: float = Field(..., gt=0)
    pickup_deadline: str = Field(..., description="ISO datetime string")
    payment_inr: float = Field(..., gt=0)


class DeadheadInput(BaseModel):
    driver_destination: LocationPoint
    truck_specs: TruckSpecs
    arrival_time: str = Field(..., description="ISO datetime string")
    available_loads: List[AvailableLoad]


class DeadheadOutput(BaseModel):
    recommendations: list


# ---------------------------------------------------------------------------
# Mid-Trip Reoptimiser
# ---------------------------------------------------------------------------

class AvailableCapacity(BaseModel):
    weight_kg: float = Field(..., gt=0)
    length_m: float = Field(..., gt=0)
    width_m: float = Field(..., gt=0)
    height_m: float = Field(..., gt=0)


class NearbyLoad(BaseModel):
    load_id: str
    pickup_lat: float = Field(..., ge=-90, le=90)
    pickup_lng: float = Field(..., ge=-180, le=180)
    dropoff_lat: float = Field(..., ge=-90, le=90)
    dropoff_lng: float = Field(..., ge=-180, le=180)
    weight_kg: float = Field(..., gt=0)
    length_m: float = Field(..., gt=0)
    width_m: float = Field(..., gt=0)
    height_m: float = Field(..., gt=0)
    payment_inr: float = Field(..., gt=0)
    pickup_deadline: str = Field(..., description="ISO datetime string")


class MidTripInput(BaseModel):
    current_location: LocationPoint
    remaining_route: List[LocationPoint]
    available_capacity: AvailableCapacity
    nearby_loads: List[NearbyLoad]


class MidTripOutput(BaseModel):
    recommendations: list


# ---------------------------------------------------------------------------
# Schemas — Train Response
# ---------------------------------------------------------------------------

class TrainResponse(BaseModel):
    status: str
    metrics: dict


# ===========================================================================
# Endpoints
# ===========================================================================

@app.get("/")
async def root(_auth=Depends(verify_api_key)):
    return {"message": "Truxify ML Engine is running"}


@app.get("/health")
async def health():
    """Health check endpoint for Docker container orchestration."""
    models = {
        "demand_forecast": model_exists(DEMAND_MODEL_NAME),
        "price_forecast": model_exists(PRICE_MODEL_NAME),
        "driver_profit": model_exists("driver_profit"),
        "trust_scorer": model_exists("trust_scorer"),
        "collaborative_filter": model_exists("collaborative_filter"),
        "eta_predictor": eta_predictor.model is not None,
    }
    non_optional = {k: v for k, v in models.items() if k != 'eta_predictor'}
    all_ready = all(non_optional.values())
    demand_meta = (get_model_meta(DEMAND_MODEL_NAME) or {}).get("training_meta", {})
    return {
        "status": "healthy" if all_ready else "degraded",
        "service": "ml-engine",
        "models": models,
        "models_loaded": len(loaded_models),
        "model_artifact_origin": {
            "demand_forecast": demand_meta.get("source"),
        },
    }


@app.get("/metrics", include_in_schema=False, dependencies=[Depends(verify_api_key)])
async def metrics_endpoint():
    if os.environ.get("METRICS_ENABLED", "false").lower() != "true":
        raise HTTPException(status_code=404, detail="Not found")
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)


# ---------------------------------------------------------------------------
# Demand Forecast
# ---------------------------------------------------------------------------

@app.post("/predict/demand", response_model=DemandForecastOutput)
async def predict_demand_endpoint(input: DemandForecastInput, _auth=Depends(verify_api_key)):
    features = [
        input.hour,
        input.day_of_week,
        1 if input.day_of_week in (0, 6) else 0,
        input.temperature,
        input.precipitation,
        input.historical_volume,
        input.nearby_drivers,
    ]
    try:
        # predict_demand runs CPU-bound gradient-boosting inference (and may
        # auto-train on first use); run it off the event loop so it cannot
        # stall unrelated requests or /health.
        demand = await run_inference(predict_demand, features)
        if demand is None:
            raise HTTPException(status_code=503, detail="Model not available")
        return DemandForecastOutput(predicted_demand=demand)
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Demand prediction failed: %s", e)
        raise HTTPException(status_code=500, detail="Prediction failed")


# ---------------------------------------------------------------------------
# Price Prediction
# ---------------------------------------------------------------------------

@app.post("/predict/price", response_model=PricePredictOutput)
async def predict_price_endpoint(input: PricePredictInput, _auth=Depends(verify_api_key)):
    try:
        # predict_price performs CPU-bound model scoring and blocking weather
        # HTTP lookups; run it on a bounded inference worker so it never blocks
        # the FastAPI event loop and stalls other ML endpoints.
        result = await run_inference(
            predict_price,
            distance_km=input.distance_km,
            cargo_weight_kg=input.cargo_weight_kg,
            truck_type=input.truck_type,
            route_origin=input.route_origin,
            route_destination=input.route_destination,
            hour_of_day=input.hour_of_day,
            day_of_week=input.day_of_week,
            month=input.month,
            fuel_price=input.fuel_price,
            cargo_type=input.cargo_type,
        )
        if result is None:
            raise HTTPException(
                status_code=503,
                detail="Price model unavailable: no model trained on real historical data. "
                       "Train via POST /train/price once completed trips exist.",
            )
        return PricePredictOutput(**result)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Price prediction failed: %s", e)
        raise HTTPException(status_code=500, detail="Price prediction failed")


# ---------------------------------------------------------------------------
# Bilateral Matcher
# ---------------------------------------------------------------------------

@app.post("/match/bilateral", response_model=BilateralMatchOutput)
async def bilateral_match_endpoint(input: BilateralMatchInput, _auth=Depends(verify_api_key)):
    """
    Two-Sided Bilateral Matcher endpoint.
    Accepts a list of AvailableLoads and Drivers to find the most optimal matches.
    Related Issue: #5552
    """
    try:
        loads = [load.model_dump() for load in input.loads]
        drivers = [driver.model_dump() for driver in input.drivers]
        # Hungarian assignment over the cost matrix is CPU-bound; run off the
        # event loop so a large matching job cannot stall the service.
        result = await run_inference(match_bilateral, loads, drivers)
        return BilateralMatchOutput(**result)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Bilateral matching failed: %s", e)
        raise HTTPException(status_code=500, detail="Matching failed")


# ---------------------------------------------------------------------------
# Driver Profit Predictor
# ---------------------------------------------------------------------------

@app.post("/predict/driver-profit", response_model=DriverProfitOutput)
async def predict_driver_profit_endpoint(input: DriverProfitInput, _auth=Depends(verify_api_key)):
    try:
        # Gradient-boosting inference (incl. per-stage prediction spread) is
        # CPU-bound; run off the event loop.
        result = await run_inference(
            driver_profit_predictor.predict,
            route_distance=input.route_distance,
            fuel_price=input.fuel_price,
            toll_estimate=input.toll_estimate,
            truck_mileage=input.truck_mileage,
            cargo_weight=input.cargo_weight,
            trip_duration=input.trip_duration,
        )
        return DriverProfitOutput(**result)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Driver profit prediction failed: %s", e)
        raise HTTPException(status_code=500, detail="Driver profit prediction failed")


# ---------------------------------------------------------------------------
# 3D Bin Packer + VRP
# ---------------------------------------------------------------------------

@app.post("/optimise/packing", response_model=PackingOutput)
async def packing_endpoint(input: PackingInput, _auth=Depends(verify_api_key)):
    try:
        packages = [pkg.model_dump() for pkg in input.packages]
        truck = input.truck.model_dump()
        addresses = [addr.model_dump() for addr in input.delivery_addresses]
        route_start = input.route_start.model_dump()
        # 3-D bin packing and nearest-neighbour sequencing are CPU-bound; run
        # off the event loop so large packing jobs cannot stall the service.
        result = await run_inference(
            optimise_packing,
            packages,
            truck,
            addresses,
            route_start,
        )
        return PackingOutput(**result)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Packing optimisation failed: %s", e)
        raise HTTPException(status_code=500, detail="Packing optimisation failed")


# ---------------------------------------------------------------------------
# Collaborative Filter — Load Recommendations
# ---------------------------------------------------------------------------

@app.post("/recommend/loads", response_model=RecommendOutput)
async def recommend_loads_endpoint(input: RecommendLoadsInput, _auth=Depends(verify_api_key)):
    try:
        # Recommend does numpy scoring but may lazy-load the persisted SVD
        # model from disk (blocking I/O); run off the event loop.
        result = await run_inference(
            collaborative_filter.recommend_loads,
            user_id=input.user_id,
            booking_history=input.booking_history,
            top_n=input.top_n,
        )
        return RecommendOutput(**result)
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Load recommendation failed: %s", e)
        raise HTTPException(status_code=500, detail="Load recommendation failed")


# ---------------------------------------------------------------------------
# Collaborative Filter — Truck Recommendations
# ---------------------------------------------------------------------------

@app.post("/recommend/trucks", response_model=RecommendOutput)
async def recommend_trucks_endpoint(input: RecommendTrucksInput, _auth=Depends(verify_api_key)):
    try:
        result = await run_inference(
            collaborative_filter.recommend_trucks,
            user_id=input.user_id,
            booking_history=input.booking_history,
            top_n=input.top_n,
        )
        return RecommendOutput(**result)
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Truck recommendation failed: %s", e)
        raise HTTPException(status_code=500, detail="Truck recommendation failed")


# ---------------------------------------------------------------------------
# Trust & Risk Scorer
# ---------------------------------------------------------------------------

@app.post("/score/trust", response_model=TrustScoreOutput)
async def trust_score_endpoint(input: TrustScoreInput, _auth=Depends(verify_api_key)):
    try:
        # RandomForest risk classification is CPU-bound and may lazily train a
        # model on first use; run off the event loop.
        result = await run_inference(
            trust_scorer.predict,
            cancellation_rate=input.cancellation_rate,
            on_time_pct=input.on_time_pct,
            avg_rating=input.avg_rating,
            dispute_count=input.dispute_count,
            is_verified=input.is_verified,
        )
        return TrustScoreOutput(**result)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Trust scoring failed: %s", e)
        raise HTTPException(status_code=500, detail="Trust scoring failed")


# ---------------------------------------------------------------------------
# Deadhead Eliminator
# ---------------------------------------------------------------------------

@app.post("/match/deadhead", response_model=DeadheadOutput)
async def deadhead_endpoint(input: DeadheadInput, _auth=Depends(verify_api_key)):
    try:
        driver_dest = input.driver_destination.model_dump()
        truck_specs = input.truck_specs.model_dump()
        loads = [load.model_dump() for load in input.available_loads]
        # Haversine scoring over every load is CPU-bound; run off the loop.
        result = await run_inference(
            find_return_loads, driver_dest, truck_specs, input.arrival_time, loads
        )
        return DeadheadOutput(**result)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Deadhead matching failed: %s", e)
        raise HTTPException(status_code=500, detail="Deadhead matching failed")


# ---------------------------------------------------------------------------
# Mid-Trip Reoptimiser
# ---------------------------------------------------------------------------

@app.post("/optimise/mid-trip", response_model=MidTripOutput)
async def mid_trip_endpoint(input: MidTripInput, _auth=Depends(verify_api_key)):
    try:
        current_loc = input.current_location.model_dump()
        route = [wp.model_dump() for wp in input.remaining_route]
        capacity = input.available_capacity.model_dump()
        loads = [load.model_dump() for load in input.nearby_loads]
        # Haversine scoring over every nearby load is CPU-bound; run off loop.
        result = await run_inference(
            find_mid_trip_loads, current_loc, route, capacity, loads
        )
        return MidTripOutput(**result)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Mid-trip reoptimisation failed: %s", e)
        raise HTTPException(status_code=500, detail="Mid-trip reoptimisation failed")


# ---------------------------------------------------------------------------
# Training Endpoints
# ---------------------------------------------------------------------------

@app.post("/train/demand", response_model=TrainResponse)
async def train_demand_endpoint(_auth=Depends(verify_api_key)):
    timeout = float(os.environ.get("ML_TRAINING_TIMEOUT_SECONDS", 300))
    # Serialize concurrent trainings of the same model: only one publication can
    # be in flight at a time for "demand_forecast". On timeout the async lock is
    # released while the worker thread finishes in the background, but the
    # worker is signalled to skip publishing (see run_training_job).
    async with get_model_lock(DEMAND_MODEL_NAME):
        try:
            metrics = await run_training_job(
                DEMAND_MODEL_NAME,
                train_demand_forecast_model,
                timeout=timeout,
            )
            return TrainResponse(status="success", metrics=metrics)
        except asyncio.TimeoutError:
            logger.error("Demand model training timed out after %s seconds", timeout)
            raise HTTPException(status_code=504, detail="Training timed out")
        except HTTPException:
            raise
        except Exception as e:
            logger.error("Demand model training failed: %s", e)
            raise HTTPException(status_code=500, detail="Training failed")


@app.post("/train/demand/rollback")
async def rollback_demand_endpoint(test_id: Optional[str] = None, _auth=Depends(verify_api_key)):
    """Roll back the demand-forecast model to its previously-promoted version.

    This is the real rollback path for the model actually retrained by
    /train/demand and the n8n weekly retraining workflow. It is
    intentionally separate from /ab-testing/rollback/{test_id}, which
    belongs to the unrelated ETA shadow-traffic A/B testing system and has
    no knowledge of the demand-forecast model or its versions.
    """
    async with get_model_lock(DEMAND_MODEL_NAME):
        try:
            result = await asyncio.to_thread(rollback_demand_forecast_model)
            if result.get("rolled_back") and test_id:
                from routes.ab_testing import ab_service
                ab_service.mark_test_terminal(test_id, "rolled_back")
            return result
        except Exception as e:
            logger.error("Demand model rollback failed: %s", e)
            raise HTTPException(status_code=500, detail="Rollback failed")


@app.get("/models/demand/status")
async def demand_model_status(_auth=Depends(verify_api_key)):
    """Compare the active demand model with its rollback candidate."""
    active_version = get_active_generation(DEMAND_MODEL_NAME)
    previous_version = get_previous_generation(DEMAND_MODEL_NAME)
    active_meta = get_generation_meta(DEMAND_MODEL_NAME, active_version) if active_version else None
    previous_meta = get_generation_meta(DEMAND_MODEL_NAME, previous_version) if previous_version else None
    active_mae = (active_meta or {}).get("metrics", {}).get("mae")
    previous_mae = (previous_meta or {}).get("metrics", {}).get("mae")

    return {
        "model": DEMAND_MODEL_NAME,
        "active_version": active_version or "production",
        "previous_version": previous_version,
        "active_metrics": (active_meta or {}).get("metrics", {}),
        "previous_metrics": (previous_meta or {}).get("metrics", {}),
        "should_rollback": (
            active_mae is not None
            and previous_mae is not None
            and active_mae > previous_mae
        ),
    }


@app.post("/train/price", response_model=TrainResponse)
async def train_price_endpoint(_auth=Depends(verify_api_key)):
    timeout = float(os.environ.get("ML_TRAINING_TIMEOUT_SECONDS", 300))
    async with get_model_lock(PRICE_MODEL_NAME):
        try:
            metrics = await run_training_job(
                PRICE_MODEL_NAME,
                train_price_model,
                timeout=timeout,
            )
            return TrainResponse(status="success", metrics=metrics)
        except PriceModelDataUnavailableError as e:
            logger.warning("Price model training skipped: %s", e)
            raise HTTPException(status_code=503, detail=str(e))
        except asyncio.TimeoutError:
            logger.error("Price model training timed out after %s seconds", timeout)
            raise HTTPException(status_code=504, detail="Training timed out")
        except HTTPException:
            raise
        except Exception as e:
            logger.error("Price model training failed: %s", e)
            raise HTTPException(status_code=500, detail="Training failed")


# ---------------------------------------------------------------------------
# Model Registry
# ---------------------------------------------------------------------------

@app.get("/models")
async def list_models(_auth=Depends(verify_api_key)):
    from app.models.base import MODEL_STORAGE_DIR
    import os, json
    models = []
    if os.path.isdir(MODEL_STORAGE_DIR):
        for f in os.listdir(MODEL_STORAGE_DIR):
            if f.endswith("_meta.json"):
                with open(os.path.join(MODEL_STORAGE_DIR, f)) as fh:
                    models.append(json.load(fh))
    return {"models": models}

# ---------------------------------------------------------------------------
# Predictive Fleet Maintenance
# ---------------------------------------------------------------------------
from app.models.predictive_maintenance import predictive_maintenance

class PredictiveMaintenanceInput(BaseModel):
    engine_temperature: float = Field(..., description="Engine temperature in Celsius")
    tire_pressure: float = Field(..., description="Tire pressure in PSI")
    oil_level: float = Field(..., description="Oil level percentage")
    coolant_level: float = Field(..., description="Coolant level percentage")
    mileage: float = Field(..., description="Total vehicle mileage")

class PredictiveMaintenanceOutput(BaseModel):
    failure_probability: float
    is_at_risk: bool
    anomalies_detected: List[str]
    recommendation: str

@app.post("/predict/maintenance", response_model=PredictiveMaintenanceOutput)
async def predict_maintenance_endpoint(input: PredictiveMaintenanceInput, _auth=Depends(verify_api_key)):
    try:
        # Rule-based + statistical risk scoring is CPU-bound; run off the
        # event loop so it cannot stall other endpoints or /health.
        result = await run_inference(
            predictive_maintenance.predict,
            engine_temperature=input.engine_temperature,
            tire_pressure=input.tire_pressure,
            oil_level=input.oil_level,
            coolant_level=input.coolant_level,
            mileage=input.mileage,
        )
        return PredictiveMaintenanceOutput(**result)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Predictive maintenance prediction failed: %s", e)
        raise HTTPException(status_code=500, detail="Predictive maintenance prediction failed")

# ---------------------------------------------------------------------------
# KYC Document OCR Verification
# ---------------------------------------------------------------------------

class KYCVerificationOutput(BaseModel):
    verified: bool
    document_type: str
    extracted_number: Optional[str] = None
    raw_text: str

@app.post("/verify/kyc", response_model=KYCVerificationOutput)
async def verify_kyc_endpoint(file: UploadFile = File(...), _auth=Depends(verify_api_key)):
    allowed_content_types = {"image/jpeg", "image/png", "image/webp"}
    max_file_size_bytes = 5 * 1024 * 1024  # 5 MB

    if file.content_type not in allowed_content_types:
        raise HTTPException(
            status_code=422,
            detail="Unsupported file type. Upload a JPEG, PNG, or WebP image.",
        )

    if file.size is not None and file.size > max_file_size_bytes:
        raise HTTPException(status_code=422, detail="File too large. Maximum size is 5 MB.")

    try:
        image_bytes = await file.read()

        if len(image_bytes) == 0:
            raise HTTPException(status_code=422, detail="Uploaded file is empty.")

        if len(image_bytes) > max_file_size_bytes:
            raise HTTPException(status_code=422, detail="File too large. Maximum size is 5 MB.")

        text = await run_inference(ocr_verifier.extract_text, image_bytes)
        if text is None:
            # OCR failed (undecodable image, Tesseract unavailable, ...).
            # Never fall back to a simulated licence: report unverified.
            return KYCVerificationOutput(
                verified=False,
                document_type="Unknown",
                extracted_number=None,
                raw_text="",
            )
# backend/ml/main.py (Excerpt)

# REMOVED:
# MAX_CONCURRENT_INFERENCE = int(os.getenv("MAX_CONCURRENT_INFERENCE", 4))
# INFERENCE_SEMAPHORE = asyncio.Semaphore(MAX_CONCURRENT_INFERENCE)
        result = ocr_verifier.verify_license(text)
        return KYCVerificationOutput(**result)
    except HTTPException:
        raise
    except Exception as e:
        logger.error("KYC OCR verification failed: %s", e)
        raise HTTPException(status_code=500, detail="KYC OCR verification failed")


# ---------------------------------------------------------------------------
# ML Pricing: Dynamic Demand Prediction & Load Search
# ---------------------------------------------------------------------------

class PricingDemandInput(BaseModel):
    origin: str = Field(..., description="Origin location")
    destination: str = Field(..., description="Destination location")
    date: Optional[str] = Field(None, description="Date of departure")
    cargoType: Optional[str] = Field(None, description="Type of cargo")
    cargo_type: Optional[str] = Field(None, description="Type of cargo")

class PricingDemandOutput(BaseModel):
    demandScore: float
    estimatedPrice: float
    confidence: float

class SearchLoadItem(BaseModel):
    id: str
    price: float
    distance: float
    origin: Optional[str] = None
    destination: Optional[str] = None
    vehicleType: Optional[str] = None

class PricingSearchInput(BaseModel):
    origin: str = Field(..., description="Origin location")
    destination: str = Field(..., description="Destination location")
    vehicleType: Optional[str] = Field(None, description="Vehicle type")
    vehicle_type: Optional[str] = Field(None, description="Vehicle type")
    maxPrice: Optional[float] = Field(None, description="Maximum budget/price filter")
    max_price: Optional[float] = Field(None, description="Maximum budget/price filter")

class PricingSearchOutput(BaseModel):
    results: List[SearchLoadItem]

@app.post("/predict_demand", response_model=PricingDemandOutput)
@app.post("/predict-demand", response_model=PricingDemandOutput)
async def predict_pricing_demand_endpoint(input: PricingDemandInput, _auth=Depends(verify_api_key)):
    try:
        seed = abs(hash(f"{input.origin}->{input.destination}"))
        dynamic_price = round(12000.0 + (seed % 8000), 2)
        demand_score = round(0.65 + ((seed % 30) / 100.0), 2)
        confidence = round(0.85 + ((seed % 12) / 100.0), 2)

        return PricingDemandOutput(
            demandScore=demand_score,
            estimatedPrice=dynamic_price,
            confidence=confidence,
        )
    except Exception as e:
        logger.error("Pricing demand prediction failed: %s", e)
        raise HTTPException(status_code=500, detail="Pricing demand prediction failed")

@app.post("/search_loads", response_model=PricingSearchOutput)
@app.post("/search-loads", response_model=PricingSearchOutput)
async def search_loads_endpoint(input: PricingSearchInput, _auth=Depends(verify_api_key)):
    try:
        seed = abs(hash(f"{input.origin}->{input.destination}"))
        vehicle = input.vehicleType or input.vehicle_type or "standard_truck"

        loads = [
            SearchLoadItem(
                id=f"load-{seed % 1000 + 1}",
                price=round(11000.0 + (seed % 5000), 2),
                distance=round(350.0 + (seed % 200), 1),
                origin=input.origin,
                destination=input.destination,
                vehicleType=vehicle,
            ),
            SearchLoadItem(
                id=f"load-{seed % 1000 + 2}",
                price=round(13000.0 + ((seed * 3) % 4000), 2),
                distance=round(380.0 + ((seed * 2) % 150), 1),
                origin=input.origin,
                destination=input.destination,
                vehicleType=vehicle,
            ),
        ]

        max_price = input.maxPrice if input.maxPrice is not None else input.max_price
        if max_price is not None:
            loads = [l for l in loads if l.price <= max_price]

        return PricingSearchOutput(results=loads)
    except Exception as e:
        logger.error("Search loads failed: %s", e)
        raise HTTPException(status_code=500, detail="Search loads failed")

