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
              <th>Course selections</th>
              <th>Alerts saved</th>
            </tr>
          </thead>
          <tbody>
            {report.channels.map(row => (
              <tr key={row.label}>
                <td data-label="Source">{row.label}</td>
                <td data-label="Link opens">{row.opens}</td>
                <td data-label="Course selections">{row.selections}</td>
                <td data-label="Alerts saved"><strong>{row.saves}</strong></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        Counts use the source in the golfer’s browser tab. Repeat visits can count again.
        One save can cover multiple dates. Unique golfers and bookings aren’t tracked here.
      </p>
    </section>
  );
}
