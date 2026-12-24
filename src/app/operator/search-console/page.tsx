import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { getCurrentOperator } from "@/lib/operator/auth";
import { googleSettings } from "@/lib/search-console/google";
import { latestReport } from "@/lib/search-console/scan";
import { IndexReport } from "./report";
import "./search-console.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Google indexing",
  robots: { index: false, follow: false },
  referrer: "no-referrer"
};

export default async function SearchConsolePage({
  searchParams
}: {
  searchParams: Promise<{ view?: string; q?: string; page?: string }>;
}) {
  if (!(await getCurrentOperator())) notFound();
  const configured = !!googleSettings() && process.env.VERCEL_ENV === "production";
  const report = configured ? await latestReport() : null;
  return (
    <main className="index-report">
      <Link href="/operator" prefetch={false}>
        ← Site overview
      </Link>
      <h1>Google indexing</h1>
      {report ? (
        <IndexReport report={report} params={await searchParams} now={+new Date()} />
      ) : (
        <p>
          {configured
            ? "Waiting for the first Google inspection."
            : "Monitoring is off. Connect the production Search Console account to start checking the sitemap."}
        </p>
      )}
    </main>
  );
}
