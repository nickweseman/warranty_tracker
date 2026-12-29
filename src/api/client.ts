import type {
  ItemAction,
  ItemInput,
  ItemWithDetails,
  PaymentCard,
  PaymentCardInput,
  PlanTemplate,
  PlanTemplateInput,
  RetailerPreset,
  RetailerPresetInput,
} from '../../shared/schemas';

export interface HealthResponse {
  ok: boolean;
  db: 'ok' | 'error';
  dbError?: string;
  r2: 'ok' | 'missing';
  buildSha: string;
  timestamp: string;
}

class ApiError extends Error {
  status: number;
  details?: unknown;
  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new ApiError(`Unexpected response (${res.status})`, res.status);
  }

  const body = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    const msg = typeof body.error === 'string' ? body.error : `Request failed (${res.status})`;
    throw new ApiError(msg, res.status, body.details);
  }
  return body as T;
}

export const api = {
  health: () => apiFetch<HealthResponse>('/api/health'),

  listCards: async () => (await apiFetch<{ cards: PaymentCard[] }>('/api/cards')).cards,
  createCard: async (input: PaymentCardInput) =>
    (
      await apiFetch<{ card: PaymentCard }>('/api/cards', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    ).card,
  updateCard: async (id: string, input: PaymentCardInput) =>
    (
      await apiFetch<{ card: PaymentCard }>(`/api/cards/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      })
    ).card,
  deleteCard: async (id: string) =>
    apiFetch<{ deleted: boolean; id: string }>(`/api/cards/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listRetailers: async () =>
    (await apiFetch<{ retailers: RetailerPreset[] }>('/api/retailers')).retailers,
  createRetailer: async (input: RetailerPresetInput) =>
    (
      await apiFetch<{ retailer: RetailerPreset }>('/api/retailers', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    ).retailer,
  updateRetailer: async (id: string, input: RetailerPresetInput) =>
    (
      await apiFetch<{ retailer: RetailerPreset }>(`/api/retailers/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      })
    ).retailer,
  deleteRetailer: async (id: string) =>
    apiFetch<{ deleted: boolean; id: string }>(`/api/retailers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listPlans: async () => (await apiFetch<{ plans: PlanTemplate[] }>('/api/plans')).plans,
  createPlan: async (input: PlanTemplateInput) =>
    (
      await apiFetch<{ plan: PlanTemplate }>('/api/plans', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    ).plan,
  updatePlan: async (id: string, input: PlanTemplateInput) =>
    (
      await apiFetch<{ plan: PlanTemplate }>(`/api/plans/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      })
    ).plan,
  deletePlan: async (id: string) =>
    apiFetch<{ deleted: boolean; id: string }>(`/api/plans/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listItems: async () => (await apiFetch<{ items: ItemWithDetails[] }>('/api/items')).items,
  getItem: async (id: string) =>
    (await apiFetch<{ item: ItemWithDetails }>(`/api/items/${encodeURIComponent(id)}`)).item,
  createItem: async (input: ItemInput) =>
    (
      await apiFetch<{ item: ItemWithDetails }>('/api/items', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    ).item,
  updateItem: async (id: string, input: ItemInput) =>
    (
      await apiFetch<{ item: ItemWithDetails }>(`/api/items/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      })
    ).item,
  deleteItem: async (id: string) =>
    apiFetch<{ deleted: boolean; id: string }>(`/api/items/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  runItemAction: async (id: string, action: ItemAction) =>
    (
      await apiFetch<{ item: ItemWithDetails }>(
        `/api/items/${encodeURIComponent(id)}/actions`,
        {
          method: 'POST',
          body: JSON.stringify(action),
        }
      )
    ).item,
};
