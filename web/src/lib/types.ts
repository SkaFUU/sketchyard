export interface BoardValue {
  core: string;
  fqbn: string;
  options: Record<string, string>;
}

export interface DeviceSummary {
  name: string;
  error?: string;
  project?: string;
  core?: string;
  fqbn?: string;
  board?: string;
  host?: string;
  port?: number;
  ota: boolean;
  method?: 'espota' | 'http' | 'none';
  protected: boolean;
  installed?: { id: string; version?: string; at: number };
  version?: string;
  status?: { online: boolean; ip?: string; via?: string; lastOnline?: number };
  lastBuild?: { id: string; at: number; ok: boolean; version?: string };
  lastFlash?: { id: string; at: number; ok: boolean; version?: string };
  latestFirmware?: { id: string; version?: string; builtAt: string };
  updateDue: boolean;
  knownBad?: string;
  running: { id: string; kind: string }[];
}

export type LibSpec = string | { git: string } | { local: string };

export function specLabel(s: LibSpec) {
  if (typeof s === 'string') return s;
  if ('git' in s) return `git: ${s.git}`;
  return `local: ${s.local}`;
}
