import type { ApiEnvelope } from "./types";

function normalizeApiBaseUrl(value: string | undefined) {
  const trimmed = value?.trim().replace(/\/+$/, "") ?? "";

  if (!trimmed || trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }

  return `https://${trimmed}`;
}

const apiBaseUrl = normalizeApiBaseUrl(import.meta.env.VITE_API_BASE_URL);

async function readJsonSafely<T>(response: Response): Promise<T | null> {
  const raw = await response.text();

  if (!raw) {
    return null;
  }

  return JSON.parse(raw) as T;
}

function normalizePath(path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;

  if (typeof window === "undefined") {
    return normalizedPath;
  }

  return normalizedPath;
}

const API_TIMEOUT_MS = 25_000;

export async function apiGet<T>(path: string): Promise<ApiEnvelope<T>> {
  const finalPath = `${apiBaseUrl}${normalizePath(path)}`;
  let response: Response;

  try {
    response = await fetch(finalPath, { signal: AbortSignal.timeout(API_TIMEOUT_MS) });
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new Error("Il servizio NBA sta impiegando troppo tempo a rispondere. Riprova tra poco.");
    }
    throw new Error("Servizio NBA non raggiungibile. Controlla la connessione e riprova.");
  }

  if (!response.ok) {
    const fallbackMessage = response.status === 503
      ? "Dati NBA temporaneamente non disponibili. Riprova piu' tardi."
      : `Errore API ${response.status}`;
    let payload: { error?: string } | null;
    try {
      payload = await readJsonSafely<{ error?: string }>(response);
    } catch {
      throw new Error(fallbackMessage);
    }
    throw new Error(typeof payload?.error === "string" && payload.error ? payload.error : fallbackMessage);
  }

  const payload = await readJsonSafely<ApiEnvelope<T>>(response);

  if (!payload) {
    throw new Error("Risposta API vuota dal backend");
  }

  return payload;
}

export async function apiPost<T>(path: string): Promise<ApiEnvelope<T>> {
  const finalPath = `${apiBaseUrl}${normalizePath(path)}`;
  let response: Response;

  try {
    response = await fetch(finalPath, { method: "POST" });
  } catch {
    throw new Error("Servizio NBA non raggiungibile. Controlla la connessione e riprova.");
  }

  const payload = await readJsonSafely<ApiEnvelope<T> & { data?: { remainingSeconds?: number } }>(response);
  if (!response.ok) {
    const remaining = payload?.data?.remainingSeconds;
    throw new Error(remaining ? `Aggiornamento già eseguito. Riprova tra ${remaining} secondi.` : `Errore API ${response.status}`);
  }

  if (!payload) {
    throw new Error("Risposta API vuota dal backend");
  }

  return payload;
}
