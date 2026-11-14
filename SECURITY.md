# Security

## Reporting a vulnerability

Please report security problems privately, not in a public issue or pull request.

Use GitHub's private vulnerability reporting: go to the repository's **Security** tab and choose **Report a
vulnerability**. Only the maintainer can see the report, and we can discuss it and agree a fix there.

Include what you can of:

- what the problem is and what an attacker could do with it
- the platform and ChibaReader version
- steps to reproduce, or a proof of concept (for example a crafted EPUB)

We'll acknowledge the report, keep you updated while it is fixed, and credit you in the advisory unless you'd rather
not be named.

## Scope

Things we especially want to hear about:

- An EPUB that runs script, reaches the network, or reads files outside the book. Book scripts are meant to be
  blocked by the content security policy on every platform.
- Ways for a book or a library folder to get the app to write or delete files it shouldn't.
- Problems with the auto-updater, such as installing an update that isn't correctly signed.

## Supported versions

Fixes go into the latest release. Please check that the problem still happens in the latest release from the
Releases page before reporting it.
