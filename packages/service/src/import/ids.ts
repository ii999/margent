/**
 * Allocates the chapter and block IDs of one source version.
 *
 * IDs are the version ID followed by a counter in base 36, so they are unique within the
 * version, short, and different from the IDs of every other version, which keeps a patch from
 * appearing to match a block of a version it was not written on.
 */
export class IdAllocator {
  private next = 0;

  constructor(private readonly versionId: string) {}

  allocate(): string {
    const id = `${this.versionId}.${this.next.toString(36)}`;
    this.next += 1;
    return id;
  }
}
