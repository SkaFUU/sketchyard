// SPDX-FileCopyrightText: 2026 SkaFUU
// SPDX-License-Identifier: AGPL-3.0-only
// AGPL-3.0 §13: users who reach the app over a network (e.g. HA ingress) get a link to the
// source code of exactly the running version (the release tag on GitHub).
export const REPO = 'https://github.com/SkaFUU/sketchyard';

export function sourceUrl(version?: string | null): string {
  const v = (version ?? '').trim();
  return /^\d+\.\d+\.\d+([-.+][\w.-]+)?$/.test(v) ? `${REPO}/tree/v${v}` : REPO;
}
