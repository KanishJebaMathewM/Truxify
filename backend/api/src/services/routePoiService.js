import { redisClient } from '../config/db.js';
import logger from '../middleware/logger.js';

export const POI_TYPES = ['fuel', 'food', 'rest', 'mechanic'];
export const DEFAULT_OVERPASS_URL =
  process.env.OVERPASS_API_URL || 'https://overpass-api.de/api/interpreter';
export const DEFAULT_CACHE_TTL_SECONDS = 6 * 60 * 60; // 6 hours
export const DEFAULT_LIMIT_PER_TYPE = 5;
export const DEFAULT_SEARCH_RADIUS_METERS = 5000;

const TYPE_TAG_QUERIES = {
  fuel: ['node["amenity"="fuel"]', 'way["amenity"="fuel"]'],
  food: [
    'node["amenity"~"^(restaurant|fast_food|cafe|dhaba)$"]',
    'way["amenity"~"^(restaurant|fast_food|cafe|dhaba)$"]',
  ],
  rest: [
    'node["highway"~"^(rest_area|services)$"]',
    'way["highway"~"^(rest_area|services)$"]',
    'node["tourism"~"^(motel|guest_house)$"]',
  ],
  mechanic: [
    'node["shop"="car_repair"]',
    'way["shop"="car_repair"]',
    'node["craft"="mechanic"]',
  ],
};

function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

export function haversineKm(a, b) {
  const R = 6371;
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * sinLng * sinLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function minDistanceToRouteKm(point, waypoints) {
  let minKm = Infinity;
  for (const wp of waypoints) {
    const d = haversineKm(point, wp);
    if (d < minKm) minKm = d;
  }
  return Number(minKm.toFixed(2));
}

/**
 * Quantizes waypoints to ~1.1km grid cells (2 decimal places) so minor GPS
 * location updates along the same route segment reuse the cached result.
 */
export function buildSegmentCacheKey(waypoints, types, limitPerType) {
  const quantized = waypoints
    .map((wp) => `${Number(wp.lat).toFixed(2)},${Number(wp.lng).toFixed(2)}`)
    .filter((val, idx, arr) => idx === 0 || val !== arr[idx - 1])
    .join('|');
  const sortedTypes = [...types].sort().join(',');
  return `route_poi:v1:${quantized}:${sortedTypes}:${limitPerType}`;
}

export function classifyOsmTags(tags = {}) {
  if (tags.amenity === 'fuel') return 'fuel';
  if (['restaurant', 'fast_food', 'cafe', 'dhaba'].includes(tags.amenity)) {
    return 'food';
  }
  if (
    ['rest_area', 'services'].includes(tags.highway) ||
    ['motel', 'guest_house'].includes(tags.tourism)
  ) {
    return 'rest';
  }
  if (tags.shop === 'car_repair' || tags.craft === 'mechanic') {
    return 'mechanic';
  }
  return null;
}

export function buildOverpassQuery(waypoints, types, radiusMeters = DEFAULT_SEARCH_RADIUS_METERS) {
  // Sample up to 6 representative points along the route to keep Overpass queries fast.
  const step = Math.max(1, Math.floor(waypoints.length / 6));
  const sampled = [];
  for (let i = 0; i < waypoints.length; i += step) {
    sampled.push(waypoints[i]);
  }
  if (sampled[sampled.length - 1] !== waypoints[waypoints.length - 1]) {
    sampled.push(waypoints[waypoints.length - 1]);
  }

  const statements = [];
  for (const wp of sampled) {
    for (const t of types) {
      const tagClauses = TYPE_TAG_QUERIES[t] || [];
      for (const clause of tagClauses) {
        statements.push(`${clause}(around:${radiusMeters},${wp.lat},${wp.lng});`);
      }
    }
  }

  return `[out:json][timeout:15];(${statements.join('')});out center 100;`;
}

export class RoutePoiService {
  constructor({
    httpClient = fetch,
    overpassUrl = DEFAULT_OVERPASS_URL,
    redis = redisClient,
    ttlSeconds = DEFAULT_CACHE_TTL_SECONDS,
  } = {}) {
    this._http = httpClient;
    this._overpassUrl = overpassUrl;
    this._redis = redis;
    this._ttlSeconds = ttlSeconds;
    this._memoryCache = new Map();
    this._inFlight = new Map();
  }

  async _getFromCache(key) {
    const mem = this._memoryCache.get(key);
    if (mem && mem.expiresAt > Date.now()) {
      return mem.value;
    }
    this._memoryCache.delete(key);

    if (this._redis) {
      try {
        const raw = await this._redis.get(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          this._memoryCache.set(key, {
            value: parsed,
            expiresAt: Date.now() + this._ttlSeconds * 1000,
          });
          return parsed;
        }
      } catch (err) {
        logger.warn({ err: err?.message }, '[RoutePoiService] Redis read failed.');
      }
    }
    return null;
  }

  async _saveToCache(key, value) {
    this._memoryCache.set(key, {
      value,
      expiresAt: Date.now() + this._ttlSeconds * 1000,
    });
    if (this._redis) {
      try {
        await this._redis.set(key, JSON.stringify(value), 'EX', this._ttlSeconds);
      } catch (err) {
        logger.warn({ err: err?.message }, '[RoutePoiService] Redis write failed.');
      }
    }
  }

  async getPoisAlongRoute({
    waypoints,
    types = POI_TYPES,
    limitPerType = DEFAULT_LIMIT_PER_TYPE,
  }) {
    const validTypes = types.filter((t) => POI_TYPES.includes(t));
    if (!Array.isArray(waypoints) || waypoints.length === 0 || validTypes.length === 0) {
      return { pois: [], cached: false };
    }

    const cacheKey = buildSegmentCacheKey(waypoints, validTypes, limitPerType);
    const cached = await this._getFromCache(cacheKey);
    if (cached) {
      return { pois: cached, cached: true };
    }

    if (this._inFlight.has(cacheKey)) {
      const pois = await this._inFlight.get(cacheKey);
      return { pois, cached: true };
    }

    const promise = this._fetchAndRank({ waypoints, validTypes, limitPerType, cacheKey });
    this._inFlight.set(cacheKey, promise);
    try {
      const pois = await promise;
      return { pois, cached: false };
    } finally {
      this._inFlight.delete(cacheKey);
    }
  }

  async _fetchAndRank({ waypoints, validTypes, limitPerType, cacheKey }) {
    const query = buildOverpassQuery(waypoints, validTypes);
    const response = await this._http(this._overpassUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `data=${encodeURIComponent(query)}`,
    });

    if (!response.ok) {
      throw new Error(`Overpass API returned HTTP ${response.status}`);
    }

    const data = await response.json();
    const elements = Array.isArray(data?.elements) ? data.elements : [];

    const byType = new Map(validTypes.map((t) => [t, []]));
    const seenIds = new Set();

    for (const el of elements) {
      const elId = `${el.type || 'node'}:${el.id}`;
      if (seenIds.has(elId)) continue;
      seenIds.add(elId);

      const lat = el.lat ?? el.center?.lat;
      const lng = el.lon ?? el.center?.lon;
      if (typeof lat !== 'number' || typeof lng !== 'number') continue;

      const poiType = classifyOsmTags(el.tags);
      if (!poiType || !byType.has(poiType)) continue;

      const distanceKm = minDistanceToRouteKm({ lat, lng }, waypoints);
      const name = el.tags?.name || `${poiType[0].toUpperCase()}${poiType.slice(1)} Stop`;

      byType.get(poiType).push({
        id: elId,
        name,
        type: poiType,
        lat,
        lng,
        distanceKm,
        navigationUrl: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`,
      });
    }

    const ranked = [];
    for (const type of validTypes) {
      const items = byType.get(type) || [];
      items.sort((a, b) => a.distanceKm - b.distanceKm);
      ranked.push(...items.slice(0, limitPerType));
    }

    ranked.sort((a, b) => a.distanceKm - b.distanceKm);
    await this._saveToCache(cacheKey, ranked);
    return ranked;
  }
}

export const routePoiService = new RoutePoiService();
