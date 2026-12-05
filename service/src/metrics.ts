import type { RoundDecision } from "./types.js";

export class ServiceMetrics {
  rounds = 0;
  retries = 0;
  providerFailures = 0;
  private readonly decisions = new Map<string, number>();

  recordRound(decisions: readonly RoundDecision[]): void {
    this.rounds += 1;
    for (const decision of decisions) {
      const key = decision.decision.toLowerCase();
      this.decisions.set(key, (this.decisions.get(key) ?? 0) + 1);
    }
  }

  render(): string {
    const lines = [
      "# HELP open_oracle_rounds_total Price rounds processed by this process.",
      "# TYPE open_oracle_rounds_total counter",
      `open_oracle_rounds_total ${this.rounds}`,
      "# HELP open_oracle_decisions_total Round decisions by outcome.",
      "# TYPE open_oracle_decisions_total counter",
      ...["publish", "skip", "hold"].map((decision) =>
        `open_oracle_decisions_total{decision="${decision}"} ${this.decisions.get(decision) ?? 0}`,
      ),
      "# HELP open_oracle_provider_failures_total Provider failures observed by this process.",
      "# TYPE open_oracle_provider_failures_total counter",
      `open_oracle_provider_failures_total ${this.providerFailures}`,
      "# HELP open_oracle_publish_retries_total Publish retries observed by this process.",
      "# TYPE open_oracle_publish_retries_total counter",
      `open_oracle_publish_retries_total ${this.retries}`,
    ];
    return `${lines.join("\n")}\n`;
  }
}
