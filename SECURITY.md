# Security policy

During the preview, security fixes target the latest `main`. Older snapshots and locally built installers have no separate support period.

## Report a vulnerability privately

On the Tuki repository, open **Security → Report a vulnerability**. Include the revision, operating system, impact and the smallest reproduction you can share safely. If the button is unavailable, request a private contact from the maintainer without describing the vulnerability publicly. Do not open a public issue or pull request containing the details.

Remove credentials, private project data and connection links. Never attach a real profile, backup or login transcript. The maintainer will investigate privately and coordinate a fix and disclosure with you.

## Trust boundaries

Tuki runs agents, terminals and Git as your operating system user. Open trusted projects only. Review agent permissions, hooks and automated actions before enabling them.

The local browser link grants access to projects, terminals and agents. Keep it private and stop the server if it leaks. Profiles and backups contain unencrypted data. Protect them with the same care as the original files. Use the provider’s own sign-in flow and keep credentials out of chats.
