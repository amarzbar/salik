// Merge rules for syncing the whole-state blob between devices.
//
// Each device keeps a copy of the server state it last synced with (the
// "base"). When the server has moved on since then, local and server copies
// are merged leaf by leaf against that base instead of one replacing the
// other: whatever this device changed since the base is kept, everything
// else comes from the server. This is what stops a device with old data from
// wiping the server (2026-11-27: an old Firefox copy replaced three months
// of history because a startup write made it look newer).

type Json = unknown;

function isObj(v: Json): v is Record<string, Json> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function deepEqual(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  }
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    return ka.every(k => k in b && deepEqual(a[k], b[k]));
  }
  return false;
}

// Three-way merge. Objects merge key by key; arrays and scalars are leaves.
// A leaf changed on both sides keeps the local value (the device in hand).
// A key deleted on one side stays deleted unless the other side changed it.
export function merge3(base: Json, local: Json, server: Json): Json {
  if (deepEqual(local, base)) return server;
  if (deepEqual(server, base)) return local;
  if (!isObj(local) || !isObj(server)) return local;
  const b = isObj(base) ? base : {};
  const out: Record<string, Json> = {};
  for (const k of new Set([...Object.keys(server), ...Object.keys(local)])) {
    const inL = k in local, inS = k in server, inB = k in b;
    if (inL && inS) {
      out[k] = merge3(b[k], local[k], server[k]);
    } else if (inL) {
      if (inB && deepEqual(local[k], b[k])) continue; // server deleted it
      out[k] = local[k];
    } else {
      if (inB && deepEqual(server[k], b[k])) continue; // this device deleted it
      out[k] = server[k];
    }
  }
  return out;
}

// For a device that has no base yet (installed before this sync existed):
// nothing says which side is newer, so the server wins every conflict and the
// device only adds what the server doesn't have.
export function mergeServerWins(local: Json, server: Json): Json {
  if (!isObj(local) || !isObj(server)) return server;
  const out: Record<string, Json> = { ...local };
  for (const k of Object.keys(server)) {
    out[k] = k in local ? mergeServerWins(local[k], server[k]) : server[k];
  }
  return out;
}
