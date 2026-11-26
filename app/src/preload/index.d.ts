export interface IdeStartResult {
  url: string
  containerName: string
  /** Where the workspace content came from: the assignment or a snapshot. */
  workspace: 'snapshot' | 'seed'
  /** true when snapshots are additionally encrypted for the teacher's key. */
  recoverableByTeacher: boolean
}

export interface SnapshotInfo {
  seq: number
  file: string
  bytes: number
  createdAt: number
}

export interface IntegrityAlert {
  severity: 'critical' | 'warning'
  action: string
  detail: string
  time: number
}

export interface NextExamApi {
  /** Connects to the sandbox container and returns the tunnel URL for the IDE. */
  startIde: () => Promise<IdeStartResult>
  /** Takes a final encrypted snapshot and closes the tunnel. */
  stopIde: () => Promise<void>
  /** Takes an encrypted snapshot of the workspace now (null if not connected). */
  snapshotNow: () => Promise<SnapshotInfo | null>
  latestSnapshot: () => Promise<SnapshotInfo | null>
  /** Integrity alerts raised so far (foreign docker exec/cp, tampered snapshots …). */
  integrityAlerts: () => Promise<IntegrityAlert[]>
  /** Subscribe; returns an unsubscribe function. */
  onIntegrityAlert: (cb: (alert: IntegrityAlert) => void) => () => void
  onSnapshot: (cb: (info: SnapshotInfo) => void) => () => void
}

declare global {
  interface Window {
    api: NextExamApi
  }
}
