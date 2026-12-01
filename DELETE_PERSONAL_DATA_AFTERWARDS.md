# ⚠ Delete these files after the broadcast is finished

These files were pushed temporarily so the broadcast can be continued from
another computer. They contain supporters' names, phone numbers and pledge
amounts, and this repository is PUBLIC.

- `config/contacts.json` – everyone from the Excel sheet
- `config/broadcast-log.json` – who has been sent to (sent / not on WhatsApp / failed)
- `broadcast_results.json` – the same status as a flat report
- `config/broadcast-image.png` + `config/broadcast-image.json` – the photo

## Continue on the other computer

    git pull
    npm install
    npm run web      # or: node web/server.js

Open http://127.0.0.1:3000 → Broadcast → tick the sheets → open
"Send manually (copy & paste)". Only people not reached yet are listed.

## When done

    git rm --cached config/contacts.json config/broadcast-log.json broadcast_results.json config/broadcast-image.png config/broadcast-image.json DELETE_PERSONAL_DATA_AFTERWARDS.md
    git commit -m "chore: remove personal data"
    git push

Note: they stay in git history until the history is rewritten (or the repo is
made private / deleted), so removing them only hides them from the latest
version.
