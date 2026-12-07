import { describe, it, expect } from "vitest";
import { scanResultSchema } from "@/types/domain";
import { isPrivateIpAddress, isSafeExternalHostname, scanDomain } from "@/lib/scanner";

describe("scan schema", () => {
  it("validates a site scan", () => {
    const parsed = scanResultSchema.parse({
      dns: "live",
      http_status: 200,
      tech_stack: ["Next.js"],
      meta: { title: "A", desc: "B", og_image: null },
      existing_content: "site",
      competitors_found: [],
    });
    expect(parsed.dns).toBe("live");
  });
});

describe("scanner SSRF guards", () => {
  it("detects private, loopback, link-local, and mapped IPv6 addresses", () => {
    expect(isPrivateIpAddress("127.0.0.1")).toBe(true);
    expect(isPrivateIpAddress("169.254.169.254")).toBe(true);
    expect(isPrivateIpAddress("10.0.0.5")).toBe(true);
    expect(isPrivateIpAddress("172.16.4.2")).toBe(true);
    expect(isPrivateIpAddress("192.168.1.10")).toBe(true);
    expect(isPrivateIpAddress("100.64.0.1")).toBe(true);
    expect(isPrivateIpAddress("::1")).toBe(true);
    expect(isPrivateIpAddress("fe80::1")).toBe(true);
    expect(isPrivateIpAddress("fd00::1")).toBe(true);
    expect(isPrivateIpAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateIpAddress("::ffff:7f00:1")).toBe(true);

    expect(isPrivateIpAddress("8.8.8.8")).toBe(false);
    expect(isPrivateIpAddress("1.1.1.1")).toBe(false);
    expect(isPrivateIpAddress("2606:4700:4700::1111")).toBe(false);
  });

  it("blocks internal hostnames and IP literals while allowing public domains", () => {
    expect(isSafeExternalHostname("localhost")).toBe(false);
    expect(isSafeExternalHostname("metadata.google.internal")).toBe(false);
    expect(isSafeExternalHostname("printer.local")).toBe(false);
    expect(isSafeExternalHostname("169.254.169.254")).toBe(false);
    expect(isSafeExternalHostname("127.0.0.1")).toBe(false);
    expect(isSafeExternalHostname("intranet")).toBe(false);

    expect(isSafeExternalHostname("startupmachine.ai")).toBe(true);
    expect(isSafeExternalHostname("sub.example.com")).toBe(true);
  });

  it("rejects private or invalid domains without making external requests", async () => {
    const result = await scanDomain({ domain: "169.254.169.254" });
    expect(result.dns).toBe("none");
    expect(result.http_status).toBeNull();
    expect(result.error).toMatch(/Invalid or private domain/);
  });
});
