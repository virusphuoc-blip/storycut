function errorMessage(data, status) {
  const details = data?.details;
  const detailText = Array.isArray(details)
    ? details.map((item) => typeof item === 'string' ? item : item.message || JSON.stringify(item)).join(' ')
    : typeof details === 'string' ? details : details ? JSON.stringify(details) : '';
  return [data?.error || `Request failed (${status}).`, detailText].filter(Boolean).join(' ');
}

async function checkedFetch(url, options = {}) {
  let response;
  try {
    response = await fetch(url, options);
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('Cannot reach the local API. Check that the backend is running, then retry.');
  }
  if (!response.ok) {
    let data;
    const text = await response.text();
    try { data = JSON.parse(text); } catch { data = { error: text || response.statusText }; }
    const error = new Error(errorMessage(data, response.status));
    error.status = response.status;
    throw error;
  }
  return response;
}

export async function request(url, { json, headers, ...options } = {}) {
  const response = await checkedFetch(url, {
    ...options,
    headers: { Accept: 'application/json', ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  });
  if (response.status === 204) return null;
  return response.json();
}

export async function readLog(url, signal) {
  return (await checkedFetch(url, { signal })).text();
}

export async function exportProject(id, name) {
  const response = await checkedFetch(`/api/projects/${encodeURIComponent(id)}/export`);
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${name.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'project'}.json`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
