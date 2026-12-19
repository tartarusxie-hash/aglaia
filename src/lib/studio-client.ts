import { apiRequest } from "./account-client";

export type Palette = {
  name?: string;
  background: string;
  text: string;
  muted: string;
  accent: string;
  border: string;
};

export type StudioInput = {
  brand: string;
  industry?: string;
  audience?: string;
  language?: string;
  style?: string;
  color?: string;
  palette?: Palette;
  palette_id?: string;
  need?: string;
  description?: string;
  content?: string;
  asset_ids?: string[];
  page_count?: number;
  pages?: { path: string; title: string; purpose?: string }[];
  recipe_entry?: number;
  preferences?: { style_id?: string; palette_id?: string; custom_palette?: { bg: string; text: string; muted: string; accent: string; border: string } };
  mode?: "simple" | "expert";
  template_id?: string;
  template_values?: Record<string, string>;
};

export type DesignDirection = {
  id: string;
  name: string;
  description: string;
  reason: string;
  style: string;
  style_name: string;
  palette_id: string;
  palette: Palette;
  preview_type: "wireframe";
  preview_src: null;
  recipe_entry?: number | null;
  representative?: { site: string; url: string; entry: number; tier: string } | null;
  supporting?: { site: string; url: string }[];
};

export type DesignBrief = {
  brief: Required<Pick<StudioInput, "brand" | "industry" | "audience" | "language" | "need">> & StudioInput;
  directions: DesignDirection[];
  recommended_direction_id: string;
};

export type StudioDraft = {
  id: string;
  title: string;
  input: StudioInput;
  direction: DesignDirection | Record<string, never>;
  parent_generation_id: string | null;
  submitted_generation_id: string | null;
  created_at: string;
  updated_at: string;
};

export type Generation = {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed";
  stage: "queued" | "preparing" | "generating" | "validating" | "finalizing" | "completed";
  input: StudioInput;
  direction: DesignDirection | Record<string, never>;
  html?: string;
  pages?: { path: string; title: string }[];
  model: string;
  usage: { prompt_tokens: number; completion_tokens: number };
  error: string;
  parent_id: string | null;
  root_id: string;
  version: number;
  revision_instruction: string;
  attempts: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

export type HistoryItem =
  | ({ kind: "draft"; status: "draft" } & StudioDraft)
  | { kind: "generation"; id: string; title: string; status: Generation["status"]; generation: Generation };

const json = (body: unknown, method = "POST", idempotencyKey?: string): RequestInit => ({
  method,
  headers: {
    "Content-Type": "application/json",
    ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
  },
  body: JSON.stringify(body),
});

export const studioClient = {
  status: () => apiRequest<{ generation_available: boolean; storage_available: boolean; model: string; owner: boolean }>("/api/studio/status"),
  createBrief: (input: Pick<StudioInput, "brand" | "description" | "language" | "content" | "asset_ids" | "industry" | "preferences">) =>
    apiRequest<DesignBrief>("/api/studio/briefs", json(input)),
  saveDraft: (input: StudioInput, direction: DesignDirection | Record<string, never>, draftId?: string | null, parentGenerationId?: string | null) =>
    apiRequest<{ draft: StudioDraft }>(`/api/studio/drafts${draftId ? `/${draftId}` : ""}`, json({ input, direction, parent_generation_id: parentGenerationId }, draftId ? "PUT" : "POST")),
  getDraft: (id: string) => apiRequest<{ draft: StudioDraft }>(`/api/studio/drafts/${id}`),
  createGeneration: (input: StudioInput, direction: DesignDirection | Record<string, never>, idempotencyKey: string, draftId?: string | null) =>
    apiRequest<{ generation: Generation; duplicate: boolean }>("/api/studio/generations", json({ ...input, direction, palette_id: direction && "palette_id" in direction ? direction.palette_id : undefined, draft_id: draftId || undefined }, "POST", idempotencyKey)),
  createRevision: (parentId: string, instruction: string, idempotencyKey: string, draftId?: string | null) =>
    apiRequest<{ generation: Generation; duplicate: boolean }>(`/api/studio/generations/${parentId}/revisions`, json({ instruction, draft_id: draftId || undefined }, "POST", idempotencyKey)),
  getGeneration: (id: string) => apiRequest<{ generation: Generation }>(`/api/studio/generations/${id}`),
  history: (filter = "all") => apiRequest<{ items: HistoryItem[] }>(`/api/studio/history?filter=${encodeURIComponent(filter)}`),
};

export function announce(name: string, detail: unknown = {}) {
  document.dispatchEvent(new CustomEvent(name, { detail }));
}
