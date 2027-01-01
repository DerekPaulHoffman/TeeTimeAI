// Text changes are discovery signals. Calendar acceptance still requires
// a unique venue and provider, a released date and independent readings.
export function mentionsPublicPlay(text:string) {
  return /\b(?:open to (?:the )?public|public (?:play|golf (?:course|club)|tee times?|welcome)|visitors? welcome|daily[- ]fee golf|non[- ]?members? welcome)\b/iu.test(text);
}

export function mentionsPrivatePlay(text:string) {
  return /\b(?:members?[- ]only|residents?[- ]only|private(?:,? member[- ]owned)? (?:golf )?(?:course|club)|owner\/residents)\b/iu.test(text);
}

export function restrictedPlay(text:string) {
  // A lesson is a separate product. Keep every other private-play warning
  // and every explicit restriction, even when a public button is present.
  const play=text.replace(/\bprivate (?:golf )?lessons? (?:are )?available\b/giu,"");
  return /\b(?:private|members?[- ]only|residents?[- ]only|(?:not|no|never|closed)\b.{0,30}\bpublic|sign[- ]?in required|closed for (?:the )?season|(?:tee times?|booking|reservations?)\b.{0,35}\b(?:unavailable|closed|paused|suspended))\b/iu.test(play);
}
