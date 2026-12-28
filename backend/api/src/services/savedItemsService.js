import { z } from 'zod';
import { supabaseAdmin } from '../config/db.js';

export const MAX_SAVED_ADDRESSES = 25;
export const MAX_SHIPMENT_TEMPLATES = 25;

export class ValidationError extends Error {
  constructor(message, details = []) {
    super(message);
    this.statusCode = 400;
    this.details = details;
  }
}

export class LimitExceededError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
  }
}

export class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 404;
  }
}

const phoneRegex = /^(\+91[\-\s]?)?[6-9]\d{9}$|^\+?[1-9]\d{9,14}$/;
const pincodeRegex = /^\d{6}$/;

export const savedAddressCreateSchema = z.object({
  label: z.string().trim().min(2, 'label must be at least 2 characters').max(80),
  address_line: z.string().trim().min(5, 'address_line must be at least 5 characters').max(300),
  city: z.string().trim().min(2, 'city must be at least 2 characters').max(100),
  state: z.string().trim().min(2, 'state must be at least 2 characters').max(100),
  pincode: z.string().trim().regex(pincodeRegex, 'pincode must be a 6-digit code'),
  contact_name: z.string().trim().min(2, 'contact_name must be at least 2 characters').max(100),
  contact_phone: z.string().trim().regex(phoneRegex, 'contact_phone must be a valid phone number'),
  landmark_notes: z.string().trim().max(250, 'landmark_notes cannot exceed 250 characters').optional().default(''),
  latitude: z.number().min(-90).max(90).optional().nullable(),
  longitude: z.number().min(-180).max(180).optional().nullable(),
  is_default: z.boolean().optional().default(false),
});

export const savedAddressUpdateSchema = savedAddressCreateSchema.partial().refine(
  (data) => Object.keys(data).length > 0,
  { message: 'At least one field must be provided for update' },
);

export const shipmentTemplateCreateSchema = z.object({
  name: z.string().trim().min(2, 'name must be at least 2 characters').max(80),
  goods_type: z.string().trim().min(2, 'goods_type is required').max(60),
  weight_kg: z.number({ invalid_type_error: 'weight_kg must be a number' }).positive('weight_kg must be greater than 0').max(100000),
  length_cm: z.number({ invalid_type_error: 'length_cm must be a number' }).positive('length_cm must be greater than 0').max(5000),
  width_cm: z.number({ invalid_type_error: 'width_cm must be a number' }).positive('width_cm must be greater than 0').max(5000),
  height_cm: z.number({ invalid_type_error: 'height_cm must be a number' }).positive('height_cm must be greater than 0').max(5000),
  pickup_address: z.string().trim().min(5, 'pickup_address must be at least 5 characters').max(300),
  drop_address: z.string().trim().min(5, 'drop_address must be at least 5 characters').max(300),
  pickup_lat: z.number().min(-90).max(90).optional().nullable(),
  pickup_lng: z.number().min(-180).max(180).optional().nullable(),
  drop_lat: z.number().min(-90).max(90).optional().nullable(),
  drop_lng: z.number().min(-180).max(180).optional().nullable(),
  stacked: z.boolean().optional().default(true),
  fragile: z.boolean().optional().default(false),
});

export const shipmentTemplateUpdateSchema = shipmentTemplateCreateSchema.partial().refine(
  (data) => Object.keys(data).length > 0,
  { message: 'At least one field must be provided for update' },
);

function validateWith(schema, payload) {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`);
    throw new ValidationError(issues[0] || 'Invalid input', issues);
  }
  return parsed.data;
}

function createSupabaseStore(table) {
  return {
    async listByUser(userId) {
      if (!supabaseAdmin) return [];
      const { data, error } = await supabaseAdmin
        .from(table)
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data || [];
    },
    async countByUser(userId) {
      if (!supabaseAdmin) return 0;
      const { count, error } = await supabaseAdmin
        .from(table)
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId);
      if (error) throw error;
      return count ?? 0;
    },
    async insert(row) {
      if (!supabaseAdmin) return row;
      const { data, error } = await supabaseAdmin
        .from(table)
        .insert(row)
        .select('*')
        .single();
      if (error) throw error;
      return data;
    },
    async updateOwned(id, userId, patch) {
      if (!supabaseAdmin) return null;
      const { data, error } = await supabaseAdmin
        .from(table)
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('user_id', userId)
        .select('*')
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    async deleteOwned(id, userId) {
      if (!supabaseAdmin) return false;
      const { data, error } = await supabaseAdmin
        .from(table)
        .delete()
        .eq('id', id)
        .eq('user_id', userId)
        .select('id');
      if (error) throw error;
      return Array.isArray(data) && data.length > 0;
    },
  };
}

export async function listSavedAddresses(userId, store = createSupabaseStore('saved_addresses')) {
  return store.listByUser(userId);
}

export async function createSavedAddress(userId, payload, store = createSupabaseStore('saved_addresses')) {
  const valid = validateWith(savedAddressCreateSchema, payload);
  const count = await store.countByUser(userId);
  if (count >= MAX_SAVED_ADDRESSES) {
    throw new LimitExceededError(`Maximum limit of ${MAX_SAVED_ADDRESSES} saved addresses reached`);
  }
  return store.insert({ ...valid, user_id: userId });
}

export async function updateSavedAddress(userId, id, payload, store = createSupabaseStore('saved_addresses')) {
  const valid = validateWith(savedAddressUpdateSchema, payload);
  const updated = await store.updateOwned(id, userId, valid);
  if (!updated) {
    throw new NotFoundError('Saved address not found');
  }
  return updated;
}

export async function deleteSavedAddress(userId, id, store = createSupabaseStore('saved_addresses')) {
  const deleted = await store.deleteOwned(id, userId);
  if (!deleted) {
    throw new NotFoundError('Saved address not found');
  }
  return { deleted: true };
}

export async function listShipmentTemplates(userId, store = createSupabaseStore('shipment_templates')) {
  return store.listByUser(userId);
}

export async function createShipmentTemplate(userId, payload, store = createSupabaseStore('shipment_templates')) {
  const valid = validateWith(shipmentTemplateCreateSchema, payload);
  const count = await store.countByUser(userId);
  if (count >= MAX_SHIPMENT_TEMPLATES) {
    throw new LimitExceededError(`Maximum limit of ${MAX_SHIPMENT_TEMPLATES} shipment templates reached`);
  }
  return store.insert({ ...valid, user_id: userId });
}

export async function updateShipmentTemplate(userId, id, payload, store = createSupabaseStore('shipment_templates')) {
  const valid = validateWith(shipmentTemplateUpdateSchema, payload);
  const updated = await store.updateOwned(id, userId, valid);
  if (!updated) {
    throw new NotFoundError('Shipment template not found');
  }
  return updated;
}

export async function deleteShipmentTemplate(userId, id, store = createSupabaseStore('shipment_templates')) {
  const deleted = await store.deleteOwned(id, userId);
  if (!deleted) {
    throw new NotFoundError('Shipment template not found');
  }
  return { deleted: true };
}
