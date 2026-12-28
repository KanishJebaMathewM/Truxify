import test from 'node:test';
import assert from 'node:assert/strict';

import {
  RoutePoiService,
  DEFAULT_OVERPASS_URL,
  buildSegmentCacheKey,
  classifyOsmTags,
} from '../../src/services/routePoiService.js';

test('classifyOsmTags maps fuel, food, rest, and mechanic OSM tags', () => {
  assert.equal(classifyOsmTags({ amenity: 'fuel' }), 'fuel');
  assert.equal(classifyOsmTags({ amenity: 'restaurant' }), 'food');
  assert.equal(classifyOsmTags({ highway: 'rest_area' }), 'rest');
  assert.equal(classifyOsmTags({ shop: 'car_repair' }), 'mechanic');
  assert.equal(classifyOsmTags({ craft: 'mechanic' }), 'mechanic');
  assert.equal(classifyOsmTags({ natural: 'tree' }), null);
});

test('caches per quantized route segment so location updates do not trigger new Overpass calls', async () => {
  let fetchCalls = 0;
  let capturedUrl = null;

  const mockFetch = async (url) => {
    fetchCalls += 1;
    capturedUrl = url;
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          elements: [
            {
              type: 'node',
              id: 101,
              lat: 19.298,
              lon: 73.065,
              tags: { amenity: 'fuel', name: 'Highway HP Pump' },
            },
            {
              type: 'node',
              id: 102,
              lat: 19.301,
              lon: 73.068,
              tags: { amenity: 'restaurant', name: 'Sai Dhaba' },
            },
            {
              type: 'node',
              id: 103,
              lat: 19.302,
              lon: 73.071,
              tags: { shop: 'car_repair', name: 'Express Truck Repair' },
            },
          ],
        };
      },
    };
  };

  const service = new RoutePoiService({
    httpClient: mockFetch,
    redis: null,
  });

  const first = await service.getPoisAlongRoute({
    waypoints: [
      { lat: 19.2961, lng: 73.0611 },
      { lat: 18.7551, lng: 73.7641 },
    ],
    limitPerType: 2,
  });

  // Minor GPS location update within the same ~1.1km grid cell
  const second = await service.getPoisAlongRoute({
    waypoints: [
      { lat: 19.2989, lng: 73.0639 },
      { lat: 18.7562, lng: 73.7628 },
    ],
    limitPerType: 2,
  });

  assert.equal(capturedUrl, DEFAULT_OVERPASS_URL);
  assert.equal(fetchCalls, 1);
  assert.equal(first.cached, false);
  assert.equal(second.cached, true);
  assert.equal(first.pois.length, 3);
  assert.ok(first.pois[0].navigationUrl.startsWith('https://www.google.com/maps/dir/'));
});

test('limits suggestions per type and returns empty array when Overpass has no matches', async () => {
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return { elements: [] };
    },
  });

  const service = new RoutePoiService({
    httpClient: mockFetch,
    redis: null,
  });

  const res = await service.getPoisAlongRoute({
    waypoints: [{ lat: 19.0, lng: 73.0 }],
  });

  assert.deepEqual(res.pois, []);
  assert.equal(
    buildSegmentCacheKey([{ lat: 19.001, lng: 73.002 }], ['fuel'], 5),
    buildSegmentCacheKey([{ lat: 19.004, lng: 73.004 }], ['fuel'], 5),
  );
});
