export const SUPABASE_URL = "https://vcrrdcflfzyycispehps.supabase.co";
export const SUPABASE_KEY = "sb_publishable_zKu_YZ9R1j4rG8y58ZL7Ow_qo4BmQSP";

export async function sb(path, options = {}) {
  const headers = {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    ...(options.headers || {}),
  };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!response.ok) {
    const error = new Error((data && data.message) || response.statusText);
    error.code = (data && data.code) || "";
    error.status = response.status;
    throw error;
  }
  return data;
}
