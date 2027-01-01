# At my age

How old was everyone in that movie, and what were they making at my age?
Live at https://at-my-age.vercel.app

- `index.html`: the whole page. Ages are worked out on the fly, never stored.
- `api/tmdb.js`: the only code that talks to TMDB. Reads `TMDB_TOKEN` from Vercel's environment variables. Never commit the token.
- No build step. Pushing to `main` deploys through Vercel.

Filming age is release date minus one year, unless the movie is in `KNOWN` in `index.html` or has a date saved in your browser.

This product uses the TMDB API but is not endorsed or certified by TMDB.
