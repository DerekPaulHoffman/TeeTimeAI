# Friend and Facebook referrals

Use [Invite a golf buddy](https://teetimespot.com/?ref=friend) after saving an alert or **Share Tee Time Spot** in the footer. The button opens the device share menu when available. Otherwise it copies the public link or shows it for manual copying. Closing the menu cancels the action. The recipient sets up an independent alert. To receive the same alert, playing partners can use the existing additional-recipient option.

## Public links

- Send [the friend link](https://teetimespot.com/?ref=friend) to a playing partner.
- Use a public page such as [Phoenix](https://teetimespot.com/locations/arizona/phoenix?ref=facebook) with `ref=facebook` when sharing in a group that allows it.
- Keep the labels identical across people. Never include contact information, a dashboard link, an alert identifier, or an email stop link.

## Reading the report

Open [Customers → Friend and Facebook referrals](https://teetimespot.com/operator?tab=customers&range=7d#referrals) as an operator and select seven or thirty days. The range uses Eastern calendar days.

| Measure | What counts |
| --- | --- |
| Share menu actions | The browser resolved a share request. Delivery to another person is unknown. |
| Invite link copies | The browser confirmed a clipboard write. Manual copying is excluded. |
| Link opens | A page loaded from a recognized tagged link or a Facebook referrer. Reloading a tagged URL counts again. |
| Course selections | The existing course selection event recorded in a referred tab. |
| Alerts saved | The authenticated server saved a referred submission. Multiple dates count once. A delayed first check still counts. |

The first two counters cover outgoing invites from all public sources. The table measures incoming activity. The report excludes automated, test and unclassified traffic. These are independent event totals. They cannot establish a count of individual golfers, conversions per person or completed bookings.

## Attribution and limitations

The browser recognizes a single `ref=friend` or `ref=facebook` value. An explicit friend link wins even when opened through Facebook. Facebook hostnames can supply a fallback when the tag is missing. The label follows navigation in the same tab through sign-in. A new recognized link replaces the earlier label. Blocked session storage, a new tab, blockers and dropped analytics can reduce counts.

Only a fixed source label travels in the referral header on an alert submission. Sources are hints provided by the browser. Only the save route creates `referral_alert_saved` after persistence. Public analytics cannot submit that event. The extra write runs after the response and can fail independently of the alert. It has no owner, recipient, search or invite identifier. No reward, email or social post is triggered by sharing.
