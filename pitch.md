# Email (private, to founders@metorial.com)

**Subject:** 625 Metorial tools can delete but aren't labelled destructive

Hi Tobias and Karim,

Your Snowflake `manage_database` tool can delete a database, but it's tagged `destructive: false`. So is Stripe's `manage_customers`, which can delete customers.

I wrote a checker that compares each tool's label with the request its code sends, and ran it on your public repo (commit f543098):

- 625 tools in 198 integrations have a delete option but no destructive label. 662 similar tools do have it.
- 7 plain delete tools are missing it, such as Recruitee's `delete_offer`. I have a small patch for those.
- 1,767 tools have no label at all.

Your plain delete tools are otherwise in great shape: 99% are labelled correctly.

One thing I can't tell from outside: is `destructive` meant to cover tools that only delete through one option, and what do your filters do when a label is missing? If that's handled elsewhere, this matters less.

Here's a 50-second demo (captions, no sound): [VIDEO LINK]. The checker can also run on pull requests so new mismatches get caught. I'm happy to send the code and the full list, and I haven't shared the findings publicly.

I'm also applying for the Backend Engineer role. I'm based in India; do you hire from here?

Kalyan
[PHONE / LINKEDIN / GITHUB]

---

# Video

`demo/metorial-demo.webm` is recorded and ready: 51 seconds, captions, no sound.

1. Upload it to Google Drive, or to Loom if your plan allows uploads.
2. Set sharing to "Anyone with the link" can view.
3. Open the link in a private window to check that it plays, then paste it over [VIDEO LINK] above.
