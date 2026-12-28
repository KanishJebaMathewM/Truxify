import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_SAVED_ADDRESSES,
  MAX_SHIPMENT_TEMPLATES,
  ValidationError,
  LimitExceededError,
  NotFoundError,
  listSavedAddresses,
  createSavedAddress,
  updateSavedAddress,
  deleteSavedAddress,
  listShipmentTemplates,
  createShipmentTemplate,
  updateShipmentTemplate,
  deleteShipmentTemplate,
} from '../../src/services/savedItemsService.js';

function createMemoryStore() {
  const rows = [];
  let seq = 0;

  return {
    async listByUser(userId) {
      return rows.filter((r) => r.user_id === userId);
    },
    async countByUser(userId) {
      return rows.filter((r) => r.user_id === userId).length;
    },
    async insert(row) {
      const inserted = { id: `item-${++seq}`, ...row };
      rows.push(inserted);
      return inserted;
    },
    async updateOwned(id, userId, patch) {
      const idx = rows.findIndex((r) => r.id === id && r.user_id === userId);
      if (idx === -1) return null;
      rows[idx] = { ...rows[idx], ...patch };
      return rows[idx];
    },
    async deleteOwned(id, userId) {
      const idx = rows.findIndex((r) => r.id === id && r.user_id === userId);
      if (idx === -1) return false;
      rows.splice(idx, 1);
      return true;
    },
  };
}

test('rejects invalid saved address and template payloads with clear messages', async () => {
  const store = createMemoryStore();

  await assert.rejects(
    () =>
      createSavedAddress(
        'user-a',
        {
          label: 'WH',
          address_line: 'Plot 12 MIDC',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '4110', // invalid
          contact_name: 'Asha',
          contact_phone: '9876543210',
        },
        store,
      ),
    (err) => err instanceof ValidationError && err.message.includes('6-digit'),
  );

  await assert.rejects(
    () =>
      createShipmentTemplate(
        'user-a',
        {
          name: 'Steel Coils',
          goods_type: 'Machinery',
          weight_kg: -5, // invalid
          length_cm: 100,
          width_cm: 80,
          height_cm: 60,
          pickup_address: 'Bhiwandi Hub',
          drop_address: 'Chakan Phase 2',
        },
        store,
      ),
    (err) => err instanceof ValidationError && err.message.includes('weight_kg'),
  );
});

test('enforces per-user isolation on list, update, and delete', async () => {
  const addressStore = createMemoryStore();
  const templateStore = createMemoryStore();

  const addrA = await createSavedAddress(
    'user-a',
    {
      label: 'Warehouse A',
      address_line: 'Plot 12, Bhiwandi',
      city: 'Thane',
      state: 'Maharashtra',
      pincode: '421302',
      contact_name: 'Ramesh',
      contact_phone: '9876543210',
      landmark_notes: 'Gate 2',
    },
    addressStore,
  );

  const tmplA = await createShipmentTemplate(
    'user-a',
    {
      name: 'Daily Textiles',
      goods_type: 'Textile',
      weight_kg: 2500,
      length_cm: 200,
      width_cm: 150,
      height_cm: 120,
      pickup_address: 'Bhiwandi Hub, Thane',
      drop_address: 'Chakan Phase 2, Pune',
    },
    templateStore,
  );

  assert.equal((await listSavedAddresses('user-b', addressStore)).length, 0);
  assert.equal((await listShipmentTemplates('user-b', templateStore)).length, 0);

  await assert.rejects(
    () => updateSavedAddress('user-b', addrA.id, { label: 'Hijacked' }, addressStore),
    NotFoundError,
  );
  await assert.rejects(
    () => deleteSavedAddress('user-b', addrA.id, addressStore),
    NotFoundError,
  );
  await assert.rejects(
    () => updateShipmentTemplate('user-b', tmplA.id, { name: 'Hijacked' }, templateStore),
    NotFoundError,
  );
  await assert.rejects(
    () => deleteShipmentTemplate('user-b', tmplA.id, templateStore),
    NotFoundError,
  );
});

test('enforces maximum limit for saved addresses and shipment templates', async () => {
  const addressStore = createMemoryStore();
  for (let i = 0; i < MAX_SAVED_ADDRESSES; i++) {
    await createSavedAddress(
      'user-a',
      {
        label: `Addr ${i}`,
        address_line: 'Plot 12, Bhiwandi',
        city: 'Thane',
        state: 'Maharashtra',
        pincode: '421302',
        contact_name: 'Ramesh',
        contact_phone: '9876543210',
      },
      addressStore,
    );
  }

  await assert.rejects(
    () =>
      createSavedAddress(
        'user-a',
        {
          label: 'Addr Extra',
          address_line: 'Plot 12, Bhiwandi',
          city: 'Thane',
          state: 'Maharashtra',
          pincode: '421302',
          contact_name: 'Ramesh',
          contact_phone: '9876543210',
        },
        addressStore,
      ),
    LimitExceededError,
  );

  const templateStore = createMemoryStore();
  for (let i = 0; i < MAX_SHIPMENT_TEMPLATES; i++) {
    await createShipmentTemplate(
      'user-a',
      {
        name: `Template ${i}`,
        goods_type: 'Textile',
        weight_kg: 1000,
        length_cm: 100,
        width_cm: 100,
        height_cm: 100,
        pickup_address: 'Bhiwandi Hub',
        drop_address: 'Chakan Phase 2',
      },
      templateStore,
    );
  }

  await assert.rejects(
    () =>
      createShipmentTemplate(
        'user-a',
        {
          name: 'Template Extra',
          goods_type: 'Textile',
          weight_kg: 1000,
          length_cm: 100,
          width_cm: 100,
          height_cm: 100,
          pickup_address: 'Bhiwandi Hub',
          drop_address: 'Chakan Phase 2',
        },
        templateStore,
      ),
    LimitExceededError,
  );
});
