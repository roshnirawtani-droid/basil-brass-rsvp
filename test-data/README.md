# Test guest lists

One file per rule in the spec. Upload them on the page, or with curl:

```bash
curl -F file=@test-data/10_invalid_email.xlsx https://<app>/api/upload
```

| File | Expected | What it tests |
|---|---|---|
| `01_valid_sample.xlsx` | accepted (5 guests) | Clean list: 5 guests, G004 is VIP. |
| `02_valid_e2e_5min.xlsx` | accepted (6 guests) | Demo run: capacity 4, 1-min reminders, 5-min window. G005 VIP. Replies to try: G001 yes + wife, veg · G002 yes (no food) · G003 maybe · G004 stop · G005 silent · G006 "we are 3" (waitlisted). |
| `03_valid_120_guests.xlsx` | accepted (120 guests) | Large list: invites go out in batches of 10. |
| `04_valid_1_guest.xlsx` | accepted (1 guest) | Single guest, capacity 1. |
| `05_valid_messy_format.xlsx` | accepted (3 guests) | Header/sheet case, spaces, blank row, extra sheet + column, numbers stored as text, y/1/false VIP values. |
| `06_valid_capacity_smaller_than_party.xlsx` | accepted (3 guests) | Capacity 2: a party of 3 can't be seated (waitlisted), a later single guest still fits. |
| `07_warnings_all.xlsx` | accepted + 4 warnings (2 guests) | Blank VIP, reminder gap >= window, window > 120 min, two Event rows. |
| `10_invalid_email.xlsx` | rejected (400) | Bad email on row 4. Host gets the rejection email; no guest emails. |
| `11_duplicate_guest_id.xlsx` | rejected (400) | G001 twice. |
| `12_duplicate_email.xlsx` | rejected (400) | Same email (different case). |
| `13_missing_guests_sheet.xlsx` | rejected (400) | No Guests sheet. |
| `14_missing_event_sheet.xlsx` | rejected (400) | No Event sheet (host can't be emailed). |
| `15_missing_column.xlsx` | rejected (400) | Guests sheet without the email column. |
| `16_empty_guest_list.xlsx` | rejected (400) | Headers only. |
| `17_missing_guest_fields.xlsx` | rejected (400) | One row each missing guest_id, name, email. |
| `18_no_event_row.xlsx` | rejected (400) | Event sheet with headers only. |
| `19_missing_event_id.xlsx` | rejected (400) | Subject uses `[UNKNOWN]`. |
| `20_bad_host_email.xlsx` | rejected (400) | Invalid host_email (host can't be notified). |
| `21_bad_capacity.xlsx` | rejected (400) | Capacity not a whole number. |
| `22_bad_minutes.xlsx` | rejected (400) | Zero / non-numeric minutes. |
| `23_corrupt.xlsx` | rejected (400) | Looks like a zip, isn't one. |
| `24_not_excel.csv` | rejected (400) | Wrong file type. |
| `25_empty_file.xlsx` | rejected (400) | 0-byte file. |
| `26_too_large.xlsx` | rejected (400) | Over 5 MB (not committed; the script recreates it). |

## Notes
- Guest addresses are `g001@example.com` etc. (no real inbox), so invites from an *accepted* file will bounce. To receive real emails in your own Gmail, regenerate the files with your address:
  ```bash
  node scripts/make-test-data.mjs you@gmail.com
  ```
  Guests then become `you+g001@gmail.com`, and the host becomes `you+host@gmail.com`.
- Rejected files send **no guest emails**. If the host_email is valid, the host gets `[EV-01] Upload rejected: please fix your guest list`.
- `npm test` checks every file here against `manifest.json`.
