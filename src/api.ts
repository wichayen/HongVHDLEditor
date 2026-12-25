/** Calls to the program (launcher/Launcher.cs), which reads and writes the files. */
export interface FileText { path: string; name: string; text: string; encoding: string; eol: string; mixed: boolean; stamp: string; readOnly: boolean; missing?: boolean }
export interface Entry { name: string; path: string; dir: boolean }
export interface Hit { line: number; col: number; len: number; at: number; text: string }
export interface Found { files: { path: string; hits: Hit[] }[]; hits: number; searched: number; skipped: number; more: boolean }

export async function api<T = Record<string, unknown>>(path: string, body: object = {}): Promise<T> {
  let res: Response;
  try { res = await fetch(`/api/${path}`, { method: "POST", headers: { "Content-Type": "application/json", "x-hdl-editor": "1" }, body: JSON.stringify(body) }); }
  catch { throw new Error("The program behind this window has stopped. Start HongVHDLEditor again; the text here is kept."); }
  const data = await res.json().catch(() => ({ error: `${path}: ${res.status}` }));
  if (data.error) throw new Error(data.error);
  return data;
}
