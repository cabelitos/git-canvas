/** Identifies this page, so it can ignore echoes of its own changes. */
export const client = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16)).join("");

export function get(name, params = {}) {
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value !== undefined));
  return request(`api/${name}?${query}`);
}

export function post(name, body) {
  return request(`api/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Client": client },
    body: JSON.stringify(body),
  });
}

async function request(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error("The panel lost its connection. Close it and open it again.");
  }
  const result = await response.json().catch(() => ({}));
  if (response.ok) return result;
  throw Object.assign(new Error(result.error?.message ?? "The request failed"), { code: result.error?.code });
}
