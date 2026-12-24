/**
 * What each thing is called on the map. A thing keeps its name as long as the page is open, so "the line I
 * meant before" is still that line, and no name ever comes to mean something else.
 */
export class Names {
  private readonly names = new Map<string, string>();
  private readonly keys = new Map<string, string>();

  /** `key` says which thing it is, and `short` is what it should be called. */
  of(key: string, short: string): string {
    const known = this.names.get(key);
    if (known) return known;
    let name = short || "thing";
    for (let count = 2; this.keys.has(name); count += 1) name = `${short || "thing"}-${count}`;
    this.names.set(key, name);
    this.keys.set(name, key);
    return name;
  }

  keyOf(name: string): string | undefined {
    return this.keys.get(name);
  }
}
