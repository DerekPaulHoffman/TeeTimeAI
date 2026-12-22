import type { OperatorOverview } from "@/lib/operator/overview";

export function ReferralReport({ report }: { report: NonNullable<OperatorOverview["referrals"]> }) {
  return (
    <section id="referrals" aria-labelledby="referrals-heading" className="operator-section">
      <h2 id="referrals-heading">Friend and Facebook referrals</h2>
      <p>
        Share menu actions <strong>{report.shares}</strong> · Invite link copies <strong>{report.copies}</strong>.
        These actions don’t confirm delivery.
      </p>
      <div className="operator-table-wrap">
        <table className="operator-table" aria-label="Public referral activity">
          <thead>
            <tr>
              <th>Source</th>
              <th>Link opens</th>
              <th>Searches</th>
              <th>Alert starts</th>
              <th>New accounts</th>
              <th>Alerts saved</th>
            </tr>
          </thead>
          <tbody>
            {[...report.channels, ...report.groups].map((row, index) => (
              <tr key={row.label}>
                <td data-label="Source">{index >= report.channels.length ? "↳ " : ""}{row.label}</td>
                <td data-label="Link opens">{row.opens}</td>
                <td data-label="Searches">{row.searches}</td>
                <td data-label="Alert starts">{row.selections}</td>
                <td data-label="New accounts">{row.accounts}</td>
                <td data-label="Alerts saved"><strong>{row.saves}</strong></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        Indented groups are included in Facebook totals. Group tags follow the link in the same browser tab,
        even if someone shares it elsewhere. Repeat visits can count again.
        New accounts count the first app account created through a referred search.
        One save can cover multiple dates. Unique golfers and bookings aren’t tracked here.
      </p>
    </section>
  );
}
