# Epic FHIR backend app

Exports a group's patients and lab results from Epic with the FHIR Bulk Data API, sorts the labs into normal and abnormal, and emails a report. It signs in with a private key, so no user has to log in.

## Set up

You need Node.js 20.12 or newer.

```bash
npm install
cp .env.example .env
```

### Signing key

The app signs in with `keys.json`. If you already have the key that matches the one registered with Epic, copy it into this folder. Otherwise make a new one:

```bash
npm run keys
```

This writes two files:

- `keys.json` is private. Git ignores it, and it should never be shared.
- `jwks.json` is public. Host it at an https address, and enter that address as the **Non-Production JWK Set URL** of your app on [Epic on FHIR](https://fhir.epic.com/Developer/Apps).

### Email

Fill in the `SMTP_` and `REPORT_` settings in `.env`. If `SMTP_HOST` is empty, the report is printed but not sent.

## Run

```bash
npm start
```

An export can take a while, and by default Epic allows only one per group every 24 hours. If a run stops partway, it prints an `EPIC_STATUS_URL` that you can put in `.env` to pick up the same export. Remove it again before the next export.

## Reading the report

- **Abnormal**: the result is outside its reference range.
- **Normal**: the result is within its reference range.
- **Could not be classified**: the result has no number or no usable range, so someone needs to look at it.

This is a demo for Epic's sandbox. It is not meant for clinical decisions.

## Test

```bash
npm test
```

The tests use a simulated Epic server, so they need no key or network access.
