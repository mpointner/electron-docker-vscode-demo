export interface NextExamApi {
  /** Connects to the sandbox container and returns the tunnel URL for the IDE. */
  startIde: () => Promise<{ url: string; containerName: string }>
  stopIde: () => Promise<void>
}

declare global {
  interface Window {
    api: NextExamApi
  }
}
