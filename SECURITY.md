# Security

## Reporting a vulnerability

To report a vulnerability, use this repository’s private vulnerability reporting: open the **Security** tab and choose **Report a vulnerability**. Share the details there, never in a public issue.

Never include real learner material, credentials or private local paths in a report, attachment or reproduction. The maintainers will review the report and coordinate a fix and disclosure through the repository.

## Supported versions

The current test release, identified by `version` in [package.json](package.json), receives security fixes. The teacher and pupil are responsible for the data they use. Earlier releases receive no security fixes.

| Version | Supported |
|---------|-----------|
| Current test release (see [package.json](package.json)) | ✅ |
| Other versions | ❌ |

A program already running on your computer could deliberately swap a folder for a symbolic link between Sekundanten’s check and its write. Your text could then be written somewhere else. This requires a program deliberately making that swap. The gap is not fixed in this release.
