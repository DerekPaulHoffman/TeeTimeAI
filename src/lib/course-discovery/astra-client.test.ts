import { describe, expect, it, vi } from "vitest";
import { resolveAstraClient } from "../../../scripts/automation/course-model-client.mjs";

describe("Astra Desktop model client", () => {
  const path = "C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1218.6710.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe";
  function fixture() {
    const execute = vi.fn().mockReturnValueOnce(path).mockReturnValue("codex-cli 0.180.0-alpha.5.1");
    return { execute, canonical: (value: string) => value, systemRoot: "C:\\Windows", programFiles: "C:\\Program Files" };
  }
  it("validates the installed signed package and asks that exact client for its version", () => {
    const input = fixture();
    expect(resolveAstraClient(input)).toEqual({ path, version: "codex-cli 0.180.0-alpha.5.1" });
    const script = input.execute.mock.calls[0][1].at(-1);
    expect(script).toContain("Get-AppxPackage -Name OpenAI.Codex");
    expect(script).toContain("Get-AuthenticodeSignature -LiteralPath $file");
    expect(input.execute.mock.calls[1][0]).toBe(path);
  });
  it.each(["unsigned", "old", "redirected", "foreign"])("refuses a %s client without trying a fallback", kind => {
    const input = fixture();
    if (kind === "unsigned") input.execute.mockReset().mockImplementation(() => { throw new Error("signature"); });
    if (kind === "old") input.execute.mockReturnValue("codex-cli 0.160.1");
    if (kind === "redirected") input.canonical = () => "C:\\Temp\\codex.exe";
    if (kind === "foreign") input.canonical = () => path.replace("2p2nqsd0c76g0", "other");
    expect(() => resolveAstraClient(input)).toThrow("ASTRA_DESKTOP_CLIENT_REQUIRED");
    expect(input.execute).toHaveBeenCalledTimes(kind === "old" ? 2 : 1);
  });
});
