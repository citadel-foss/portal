export interface KnownPeer {
  alias: string;
  /** `pubkey@host:port` */
  uri: string;
}

// Public mainnet nodes, so the menu shows real names; a signet node will not reach them.
export const KNOWN_PEERS: KnownPeer[] = [
  { alias: "ACINQ", uri: "03864ef025fde8fb587d989186ce6a4a186895ee44a926bfc370e2c366597a3f8f@3.33.236.230:9735" },
  { alias: "Kraken", uri: "02437c00ef5de2686a6bd60f8acb5c83d17010916010a15f479d5ef84c04f04485@67.208.234.136:9735" },
  { alias: "bfx-lnd0", uri: "033d8656219478701227199cbd6f670335c8d408a92ae88b962c49d4dc0e83e025@34.65.85.39:9735" },
  { alias: "LNBiG [Hub-1]", uri: "034ea80f8b148c750463546bd999bf7321a0e6dfc60aaf84bd0400a2e8d376c0d5@213.174.156.79:9735" },
  { alias: "Strike", uri: "03c8e5f583585cac1de2b7503a6ccd3c12ba477cfd139cd4905be504c2f48e86bd@34.73.189.183:9735" },
  { alias: "LOOP", uri: "021c97a90a411ff2b10dc2a8e32de2f29d2fa49d41bfbb52bd416e460db0747d0d@44.228.158.82:9735" },
  { alias: "block-iad-1", uri: "027100442c3b79f606f80f322d98d499eefcb060599efc5d4ecb00209c2cb54190@3.230.33.224:9735" },
];
