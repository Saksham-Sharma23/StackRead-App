import { storage } from '../storage/mmkv'

/**
 * The file of each group last read, for switching back to it (AUDIT5 D8).
 *
 * Keyed by group, in MMKV so it survives a restart. Its own module so that the
 * reader writes it and a group deletion clears it through one key builder
 * (AUDIT6 C7): the keys used to outlive their groups for good.
 */
export function lastInGroupKey(groupId: string): string {
  return `lastInGroup.${groupId}`
}

export function getLastInGroup(groupId: string): string | undefined {
  return storage.getString(lastInGroupKey(groupId))
}

export function setLastInGroup(groupId: string, fileId: string): void {
  storage.set(lastInGroupKey(groupId), fileId)
}

/** For a group that is gone for good, once its deletion can no longer be undone. */
export function forgetLastInGroup(groupId: string): void {
  storage.remove(lastInGroupKey(groupId))
}
