import { inArray } from 'drizzle-orm'
import { db } from './index.ts'
import * as t from './schema.ts'

/** ids per query when frame html is read by id */
const HTML_READ_BATCH = 200

/** The assets these frames show, as filed with their last save. */
export async function loadAssetRefs(frameIds: readonly string[]): Promise<Map<string, Set<string>>> {
  const assets = new Map<string, Set<string>>()
  for (let at = 0; at < frameIds.length; at += HTML_READ_BATCH) {
    const rows = await db
      .select()
      .from(t.assetRefs)
      .where(inArray(t.assetRefs.frameId, frameIds.slice(at, at + HTML_READ_BATCH)))
    for (const { frameId, assetId } of rows) assets.set(frameId, (assets.get(frameId) ?? new Set()).add(assetId))
  }
  return assets
}

/** The html of these frames as their rows hold it; a frame with no row is left out. */
export async function loadFrameHtml(frameIds: readonly string[]): Promise<Map<string, string>> {
  const html = new Map<string, string>()
  for (let at = 0; at < frameIds.length; at += HTML_READ_BATCH) {
    const ids = frameIds.slice(at, at + HTML_READ_BATCH)
    const rows = await db
      .select({ id: t.frames.id, html: t.frames.html })
      .from(t.frames)
      .where(inArray(t.frames.id, ids))
    for (const row of rows) html.set(row.id, row.html)
  }
  return html
}
