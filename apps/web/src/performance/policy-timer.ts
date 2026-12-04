export class PolicyTimer {
  private handle?: ReturnType<typeof setTimeout>;
  private cadence: number | null = null;
  private generation = 0;

  constructor(private readonly callback: () => void) {}

  setCadence(cadence: number | null): void {
    this.stop();
    this.cadence = cadence;
    if (cadence !== null) this.schedule();
  }

  stop(): void {
    this.generation += 1;
    if (this.handle !== undefined) clearTimeout(this.handle);
    this.handle = undefined;
  }

  private schedule(): void {
    const cadence = this.cadence;
    if (cadence === null) return;
    const generation = this.generation;
    this.handle = setTimeout(() => {
      if (generation !== this.generation) return;
      this.handle = undefined;
      this.callback();
      if (generation === this.generation) this.schedule();
    }, cadence);
  }
}
