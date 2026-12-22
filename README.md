# Nihalani's – family document vault

Private, password-protected vault for the family's documents (IDs, certificates, insurance,
vehicle papers, audit/financial reports, tax, property, medical, legal).

- **Frontend:** plain HTML/CSS/JS in `public/`
- **Backend:** one Netlify Function (`netlify/functions/api.mjs`)
- **Storage:** Netlify Blobs (files + index live on Netlify, **not** in GitHub)
- **Login:** one family password, set as the `APP_PASSWORD` environment variable

## Deploy

1. Create a **private** GitHub repo and push this folder.
2. Netlify → *Add new site → Import from Git* → pick the repo. Build settings are read from `netlify.toml`.
3. Netlify → *Site configuration → Environment variables*, add:
   - `APP_PASSWORD` – the family password (long, e.g. 4 random words)
   - `SESSION_SECRET` – any long random string
4. Redeploy. Open the site and sign in.

## Notes

- Uploads are limited to 5 MB per file (Netlify Function request limit).
- Never commit real documents to Git; `.gitignore` blocks common document types.
- Local preview: serve `public/` with any static server. On localhost it runs in a demo mode with
  sample data (nothing is stored). The real backend needs `netlify dev` (requires Node.js).
