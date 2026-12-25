/** Checks on a throwaway canvas: the live canvas would be locked to the context type it is probed with. */
export function supportsWebGL2(): boolean {
  const Context = globalThis.WebGL2RenderingContext;
  if (typeof Context !== "function") return false;
  try {
    const context = document.createElement("canvas").getContext("webgl2");
    // A truthy result is not enough: test doubles return an object for any context type.
    if (!(context instanceof Context)) return false;
    // Browsers cap live contexts, so give this one back now instead of at garbage collection.
    context.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}
