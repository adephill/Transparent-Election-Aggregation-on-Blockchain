import { describe, it, expect, beforeEach } from "vitest";
import { ClarityValue, stringAsciiCV, uintCV, listCV, tupleCV } from "@stacks/transactions";

const ERR_NOT_AUTHORIZED = 100;
const ERR_INVALID_DISTRICT = 101;
const ERR_VOTING_CLOSED = 102;
const ERR_ALREADY_AGGREGATED = 103;
const ERR_ELECTION_NOT_FOUND = 104;
const ERR_NOT_FINALIZED = 106;
const ERR_INVALID_TALLY = 107;
const ERR_ELECTION_CLOSED = 108;
const ERR_INVALID_TIMESTAMP = 109;
const ERR_INVALID_ADMIN = 110;

interface TallyEntry {
  candidate: string;
  count: number;
}

interface DistrictTally {
  votes: TallyEntry[];
  verified: boolean;
}

interface ElectionResult {
  totalVotes: number;
  candidateCounts: TallyEntry[];
  winner: string;
  certified: boolean;
  timestamp: number;
}

interface DistrictStatus {
  submitted: boolean;
  voteCount: number;
  finalized: boolean;
}

interface ElectionStatus {
  active: boolean;
  finalized: boolean;
}

interface Result<T> {
  ok: boolean;
  value: T;
}

class AggregationHubMock {
  state: {
    electionId: number;
    adminPrincipal: string;
    isElectionActive: boolean;
    aggregationComplete: boolean;
    totalDistricts: number;
    districtsFinalized: number;
    districtTallies: Map<string, DistrictTally>;
    electionResults: Map<number, ElectionResult>;
    districtStatus: Map<string, DistrictStatus>;
  } = {
    electionId: 0,
    adminPrincipal: "ST1ADMIN",
    isElectionActive: false,
    aggregationComplete: false,
    totalDistricts: 0,
    districtsFinalized: 0,
    districtTallies: new Map(),
    electionResults: new Map(),
    districtStatus: new Map(),
  };
  blockHeight: number = 0;
  caller: string = "ST1ADMIN";
  events: { event: string; [key: string]: any }[] = [];

  reset() {
    this.state = {
      electionId: 0,
      adminPrincipal: "ST1ADMIN",
      isElectionActive: false,
      aggregationComplete: false,
      totalDistricts: 0,
      districtsFinalized: 0,
      districtTallies: new Map(),
      electionResults: new Map(),
      districtStatus: new Map(),
    };
    this.blockHeight = 0;
    this.caller = "ST1ADMIN";
    this.events = [];
  }

  initializeElection(districtCount: number, timestamp: number): Result<number> {
    if (this.caller !== this.state.adminPrincipal) return { ok: false, value: ERR_INVALID_ADMIN };
    if (this.state.isElectionActive) return { ok: false, value: ERR_ELECTION_CLOSED };
    if (timestamp < this.blockHeight) return { ok: false, value: ERR_INVALID_TIMESTAMP };
    this.state.totalDistricts = districtCount;
    this.state.electionId++;
    this.state.isElectionActive = true;
    this.state.districtsFinalized = 0;
    this.state.aggregationComplete = false;
    this.state.electionResults.set(this.state.electionId, {
      totalVotes: 0,
      candidateCounts: [],
      winner: "",
      certified: false,
      timestamp: this.blockHeight,
    });
    return { ok: true, value: this.state.electionId };
  }

  aggregateDistrictTally(districtId: number, tally: TallyEntry[]): Result<boolean> {
    if (!this.state.isElectionActive) return { ok: false, value: ERR_ELECTION_CLOSED };
    if (districtId >= this.state.totalDistricts) return { ok: false, value: ERR_INVALID_DISTRICT };
    if (tally.length === 0) return { ok: false, value: ERR_INVALID_TALLY };
    const key = `${this.state.electionId}-${districtId}`;
    const districtStatus = this.state.districtStatus.get(key) || { submitted: false, voteCount: 0, finalized: false };
    if (districtStatus.finalized) return { ok: false, value: ERR_ALREADY_AGGREGATED };
    const voteCount = tally.reduce((sum, entry) => sum + entry.count, 0);
    this.state.districtTallies.set(key, { votes: tally, verified: true });
    this.state.districtStatus.set(key, { submitted: true, voteCount, finalized: true });
    this.state.districtsFinalized++;
    this.events.push({ event: "district-aggregated", electionId: this.state.electionId, districtId });
    return { ok: true, value: true };
  }

  finalizeElection(winner: string): Result<boolean> {
    if (this.caller !== this.state.adminPrincipal) return { ok: false, value: ERR_INVALID_ADMIN };
    if (!this.state.isElectionActive) return { ok: false, value: ERR_ELECTION_CLOSED };
    if (this.state.districtsFinalized !== this.state.totalDistricts) return { ok: false, value: ERR_NOT_FINALIZED };
    const election = this.state.electionResults.get(this.state.electionId);
    if (!election) return { ok: false, value: ERR_ELECTION_NOT_FOUND };
    const totalVotes = Array.from(this.state.districtStatus.entries())
      .filter(([key]) => key.startsWith(`${this.state.electionId}-`))
      .reduce((sum, [, status]) => sum + status.voteCount, 0);
    const candidateCounts = this.mergeCandidateCounts(this.state.electionId);
    this.state.electionResults.set(this.state.electionId, {
      totalVotes,
      candidateCounts,
      winner,
      certified: true,
      timestamp: this.blockHeight,
    });
    this.state.isElectionActive = false;
    this.state.aggregationComplete = true;
    this.events.push({ event: "election-finalized", electionId: this.state.electionId, winner });
    return { ok: true, value: true };
  }

  getElectionResults(id: number): ElectionResult | null {
    return this.state.electionResults.get(id) || null;
  }

  getDistrictTally(electionId: number, districtId: number): DistrictTally | null {
    return this.state.districtTallies.get(`${electionId}-${districtId}`) || null;
  }

  getDistrictStatus(electionId: number, districtId: number): DistrictStatus | null {
    return this.state.districtStatus.get(`${electionId}-${districtId}`) || null;
  }

  getElectionStatus(): Result<ElectionStatus> {
    return { ok: true, value: { active: this.state.isElectionActive, finalized: this.state.aggregationComplete } };
  }

  getTotalDistricts(): Result<number> {
    return { ok: true, value: this.state.totalDistricts };
  }

  private mergeCandidateCounts(electionId: number): TallyEntry[] {
    const tallies = Array.from(this.state.districtTallies.entries())
      .filter(([key]) => key.startsWith(`${electionId}-`))
      .map(([, tally]) => tally.votes);
    return tallies.reduce((acc, tally) => {
      tally.forEach((entry) => {
        const existing = acc.find((x) => x.candidate === entry.candidate);
        if (existing) {
          existing.count += entry.count;
        } else {
          acc.push({ ...entry });
        }
      });
      return acc;
    }, [] as TallyEntry[]);
  }
}

describe("AggregationHub", () => {
  let contract: AggregationHubMock;

  beforeEach(() => {
    contract = new AggregationHubMock();
    contract.reset();
  });

  it("initializes election successfully", () => {
    const result = contract.initializeElection(3, 100);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(1);
    expect(contract.getElectionStatus().value.active).toBe(true);
    expect(contract.getTotalDistricts().value).toBe(3);
    const election = contract.getElectionResults(1);
    expect(election?.totalVotes).toBe(0);
    expect(election?.certified).toBe(false);
  });

  it("rejects initialization by non-admin", () => {
    contract.caller = "ST2FAKE";
    const result = contract.initializeElection(3, 100);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_ADMIN);
  });

  it("rejects initialization with invalid timestamp", () => {
    contract.blockHeight = 200;
    const result = contract.initializeElection(3, 100);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_TIMESTAMP);
  });

  it("aggregates district tally successfully", () => {
    contract.initializeElection(3, 100);
    const tally = [
      { candidate: "Alice", count: 100 },
      { candidate: "Bob", count: 50 },
    ];
    const result = contract.aggregateDistrictTally(0, tally);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    const districtTally = contract.getDistrictTally(1, 0);
    expect(districtTally?.votes).toEqual(tally);
    expect(districtTally?.verified).toBe(true);
    expect(contract.getDistrictStatus(1, 0)?.voteCount).toBe(150);
    expect(contract.state.districtsFinalized).toBe(1);
    expect(contract.events).toContainEqual({ event: "district-aggregated", electionId: 1, districtId: 0 });
  });

  it("rejects tally for invalid district", () => {
    contract.initializeElection(3, 100);
    const result = contract.aggregateDistrictTally(4, [{ candidate: "Alice", count: 100 }]);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_DISTRICT);
  });

  it("rejects tally for closed election", () => {
    const result = contract.aggregateDistrictTally(0, [{ candidate: "Alice", count: 100 }]);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_ELECTION_CLOSED);
  });

  it("rejects empty tally", () => {
    contract.initializeElection(3, 100);
    const result = contract.aggregateDistrictTally(0, []);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_TALLY);
  });

  it("rejects duplicate tally submission", () => {
    contract.initializeElection(3, 100);
    contract.aggregateDistrictTally(0, [{ candidate: "Alice", count: 100 }]);
    const result = contract.aggregateDistrictTally(0, [{ candidate: "Alice", count: 200 }]);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_ALREADY_AGGREGATED);
  });

  it("finalizes election successfully", () => {
    contract.initializeElection(2, 100);
    contract.aggregateDistrictTally(0, [{ candidate: "Alice", count: 100 }, { candidate: "Bob", count: 50 }]);
    contract.aggregateDistrictTally(1, [{ candidate: "Alice", count: 200 }, { candidate: "Bob", count: 100 }]);
    const result = contract.finalizeElection("Alice");
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    const election = contract.getElectionResults(1);
    expect(election?.totalVotes).toBe(450);
    expect(election?.candidateCounts).toEqual([
      { candidate: "Alice", count: 300 },
      { candidate: "Bob", count: 150 },
    ]);
    expect(election?.winner).toBe("Alice");
    expect(election?.certified).toBe(true);
    expect(contract.getElectionStatus().value.active).toBe(false);
    expect(contract.getElectionStatus().value.finalized).toBe(true);
    expect(contract.events).toContainEqual({ event: "election-finalized", electionId: 1, winner: "Alice" });
  });

  it("rejects finalization by non-admin", () => {
    contract.initializeElection(2, 100);
    contract.caller = "ST2FAKE";
    const result = contract.finalizeElection("Alice");
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_ADMIN);
  });

  it("rejects finalization before all districts are finalized", () => {
    contract.initializeElection(2, 100);
    contract.aggregateDistrictTally(0, [{ candidate: "Alice", count: 100 }]);
    const result = contract.finalizeElection("Alice");
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NOT_FINALIZED);
  });
});