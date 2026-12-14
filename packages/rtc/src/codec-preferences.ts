/**
 * codec-preferences.ts
 *
 * Discovers the browser's supported video codecs, ranks them by
 * quality-per-bit for the given media source, and applies the preference list
 * to RTCRtpTransceiver via setCodecPreferences() — before the first
 * createOffer() call so the preference actually reaches the SDP.
 *
 * Key design constraints (per steering)
 * ──────────────────────────────────────
 * 1. REORDER only — never introduce a codec the local or remote browser does
 *    not support. The final set is always the SDP intersection.
 *
 * 2. Preserve ALL auxiliary codecs (RTX, RED, ULPFEC, flexfec, …). They are
 *    appended after the ranked primary codecs in their original relative order.
 *    Dropping RTX would disable retransmission; dropping RED/ULPFEC removes
 *    forward-error-correction — both would hurt quality and stability.
 *
 * 3. Apply exactly ONCE per transceiver, before setLocalDescription is called.
 *    After that the m-line's codec list is frozen by the SDP exchange.
 *    A per-transceiver `applied` flag prevents redundant calls that would
 *    throw InvalidStateError on some browsers.
 *
 * 4. Never assume hardware acceleration for any codec. We rank by
 *    quality-per-bit at equal bitrate (measured/reported in the literature);
 *    the actual encoder (HW vs. SW) is chosen by the browser and the OS.
 *
 * 5. Source-aware ranking:
 *      camera  → AV1 > VP9 > H.264 > VP8
 *      screen  → VP9 > AV1 > H.264 > VP8
 *    Screen share with mostly-static text content benefits from VP9's superior
 *    intra-prediction for 2D detail even without HW acceleration. AV1 is still
 *    excellent but Chromium's SW AV1 encoder has higher CPU cost for screen
 *    capture than VP9 at equivalent quality.
 *
 * 6. Automatic fallback: if the preferred family is absent from the browser's
 *    capability list, the next family is used. The final ranked list always
 *    includes at minimum VP8, which every WebRTC browser supports.
 *
 * 7. Never throws. All errors are silenced so a codec bug cannot disrupt a call.
 */

export type VideoCodecSource = "camera" | "screen";

// ─── Internal helpers ────────────────────────────────────────────────────────

/** Primary codec families, in lower-case for matching. */
const PRIMARY_FAMILIES = ["av1", "vp9", "h264", "vp8"] as const;
type PrimaryFamily = (typeof PRIMARY_FAMILIES)[number];

function familyOf(mimeType: string): PrimaryFamily | null {
  const lower = mimeType.toLowerCase();
  for (const family of PRIMARY_FAMILIES) {
    if (lower.includes(family)) return family;
  }
  return null;
}

/** Preference order: camera prioritises AV1; screen prioritises VP9. */
const CAMERA_ORDER: PrimaryFamily[] = ["av1", "vp9", "h264", "vp8"];
const SCREEN_ORDER: PrimaryFamily[] = ["vp9", "av1", "h264", "vp8"];

function rankOrder(source: VideoCodecSource): PrimaryFamily[] {
  return source === "screen" ? SCREEN_ORDER : CAMERA_ORDER;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Builds a ranked codec list from the supplied capabilities (or from
 * RTCRtpSender.getCapabilities("video") when capabilities is omitted).
 *
 * Returns null when:
 *  - the capabilities API is unavailable (older Safari / Firefox private builds)
 *  - the codec list is empty
 *
 * The returned list:
 *  1. Primary codecs — ranked by source-specific preference, all variants of
 *     each family preserved in their original order.
 *  2. Auxiliary codecs (RTX, RED, ULPFEC, flexfec, …) — appended in their
 *     original relative order so retransmission and FEC are not disrupted.
 */
export function rankedVideoCodecs(
  source: VideoCodecSource,
  capabilities?: RTCRtpCapabilities | null,
): RTCRtpCodec[] | null {
  const caps: RTCRtpCapabilities | null =
    capabilities !== undefined
      ? capabilities
      : typeof RTCRtpSender !== "undefined" &&
        typeof RTCRtpSender.getCapabilities === "function"
      ? RTCRtpSender.getCapabilities("video")
      : null;

  if (!caps) return null;

  const codecs = caps.codecs;
  if (!Array.isArray(codecs) || codecs.length === 0) return null;

  // Bucket primary codecs by family.
  const buckets = new Map<PrimaryFamily, RTCRtpCodec[]>();
  for (const family of PRIMARY_FAMILIES) buckets.set(family, []);

  const auxiliaries: RTCRtpCodec[] = [];

  for (const codec of codecs) {
    const family = familyOf(codec.mimeType ?? "");
    if (family) {
      buckets.get(family)!.push(codec);
    } else {
      // RTX, RED, ULPFEC, flexfec, CN, telephone-event, etc.
      auxiliaries.push(codec);
    }
  }

  // Assemble in source-specific order, skipping empty buckets.
  const primary: RTCRtpCodec[] = [];
  for (const family of rankOrder(source)) {
    primary.push(...buckets.get(family)!);
  }

  // Guard: at least one primary codec must be present.
  if (primary.length === 0) return null;

  return [...primary, ...auxiliaries];
}

// ─── Application to RTCPeerConnection ────────────────────────────────────────

/**
 * Marks which transceivers have already received setCodecPreferences().
 * WeakSet so closed/GC'd transceivers are released automatically.
 */
const appliedTransceivers = new WeakSet<RTCRtpTransceiver>();

/**
 * Applies a ranked codec preference to every video transceiver on `pc` that:
 *  - has not yet received setCodecPreferences() (idempotency guard), AND
 *  - is in a state where the codec list can still be changed:
 *    currentDirection is null means the transceiver has never been used in
 *    an offer/answer exchange — the only window where setCodecPreferences
 *    is guaranteed to work.
 *
 * Call this function AFTER addTrack() / addTransceiver() and BEFORE
 * createOffer().
 *
 * @param pc      The RTCPeerConnection to configure.
 * @param source  "camera" or "screen" — drives codec ranking.
 */
export function applyVideoCodecPreferences(
  pc: RTCPeerConnection,
  source: VideoCodecSource,
): void {
  if (
    typeof pc.getTransceivers !== "function" ||
    pc.signalingState === "closed"
  ) return;

  const preferred = rankedVideoCodecs(source);
  if (!preferred) return; // API not available or no primary codecs

  let transceivers: RTCRtpTransceiver[];
  try {
    transceivers = pc.getTransceivers();
  } catch {
    return;
  }

  for (const transceiver of transceivers) {
    // Only video transceivers.
    if (!isVideoTransceiver(transceiver)) continue;

    // Idempotency: skip if we already applied preferences to this transceiver.
    if (appliedTransceivers.has(transceiver)) continue;

    // setCodecPreferences() must be called before the codec list is locked by
    // an answer. After setRemoteDescription(answer) the currentDirection is set
    // and the list is frozen. We only apply when currentDirection is null
    // (transceiver never negotiated).
    if (transceiver.currentDirection !== null) continue;

    if (typeof transceiver.setCodecPreferences !== "function") continue;

    try {
      transceiver.setCodecPreferences(preferred);
      appliedTransceivers.add(transceiver);
    } catch {
      // Per-transceiver failure is intentionally swallowed:
      // - InvalidStateError: transceiver already negotiated (fine, skip it)
      // - NotSupportedError: browser doesn't support some codec in the list
      //   (the caller should not remove codecs from the list arbitrarily, but
      //    if the browser rejects the entire list, the default order is kept)
    }
  }
}

// ─── contentHint helpers ─────────────────────────────────────────────────────

/**
 * Applies the appropriate contentHint to a MediaStreamTrack.
 *
 * Camera tracks: "motion" — optimise for smooth movement, faces, hands.
 * Screen tracks: "detail" — optimise for text legibility and sharp edges.
 *
 * contentHint is a hint to the encoder/capturer; it does not change the
 * codec, resolution or framerate. It is silently ignored when unsupported.
 */
export function applyContentHint(
  track: MediaStreamTrack,
  source: VideoCodecSource,
): void {
  if (track.kind !== "video") return;
  const hint: string = source === "screen" ? "detail" : "motion";
  try {
    // The property exists in the WebRTC spec but TypeScript's lib.dom.d.ts
    // may not declare it on all versions.
    (track as MediaStreamTrack & { contentHint?: string }).contentHint = hint;
  } catch {
    // Some browsers throw if the value is not in their allowed list.
  }
}

// ─── Diagnostics helper ──────────────────────────────────────────────────────

/**
 * Returns a deduplicated list of primary codec names (e.g. ["AV1", "VP9", ...])
 * in the ranked order that would be applied for the given source.
 * Returns an empty array when RTCRtpSender.getCapabilities is unavailable
 * (test environments, older browsers).
 */
export function preferredCodecNames(source: VideoCodecSource): string[] {
  const preferred = rankedVideoCodecs(source);
  if (!preferred) return [];

  const seen = new Set<string>();
  const names: string[] = [];
  for (const codec of preferred) {
    const name = (codec.mimeType ?? "").split("/")[1]?.toUpperCase() ?? "UNKNOWN";
    if (!seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

// ─── Internal utility ────────────────────────────────────────────────────────

function isVideoTransceiver(transceiver: RTCRtpTransceiver): boolean {
  try {
    // receiver.track.kind is the most reliable indicator.
    return transceiver.receiver.track.kind === "video";
  } catch {
    return false;
  }
}
