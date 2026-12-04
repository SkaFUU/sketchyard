// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// AGPL-3.0 §13: users who reach the app over a network (e.g. HA ingress) get a link to the
// source code of exactly the running version (the release tag on GitHub).
export const REPO = 'https://github.com/SkaFUU/sketchyard';

export function sourceUrl(version?: string | null): string {
  const v = (version ?? '').trim();
  return /^\d+\.\d+\.\d+([-.+][\w.-]+)?$/.test(v) ? `${REPO}/tree/v${v}` : REPO;
}

/** Namensnennung nach AGPL-3.0 §7(b) (NOTICE): bleibt im Info-Bereich erhalten, auch in veränderten Fassungen. */
export const ATTRIBUTION = 'Sketchyard by MT-Automation (Michael Thallmayer)';
export const COPYRIGHT = 'Copyright (C) 2026 Michael Thallmayer (MT-Automation)';
export const MAKER_URL = 'https://mt-automation.at';
