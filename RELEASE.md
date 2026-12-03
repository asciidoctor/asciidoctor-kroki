# Release

Releases of the `0.x` line are made from the `0.x` branch by the `Release` GitHub Actions workflow.
The Ruby gem and the npm package share the same version and are released together.

## Changelog

Every notable change is added to the `## [Unreleased]` section of `CHANGELOG.md`, in the pull request that makes the change.
The release workflow turns this section into the section of the released version, and uses it as the notes of the GitHub release.

## Procedure

Run the workflow on the `0.x` branch with the version to release (e.g. `0.19.0`):

```sh
gh workflow run release.yml --ref 0.x -f version=0.19.0
```

The workflow can also be started from the **Actions** tab on GitHub (select the **Release** workflow, then **Run workflow** on the `0.x` branch).

The workflow will automatically:

- Update the version in `package.json`, `package-lock.json`, `ruby/lib/asciidoctor/extensions/asciidoctor_kroki/version.rb` and `ruby/Gemfile.lock`
- Roll the `Unreleased` section of `CHANGELOG.md` into a section for the version
- Commit and push the changes to `0.x`
- Create and push the tag `v<version>`
- Build and test both the npm package and the Ruby gem
- Publish to [npmjs.com](https://www.npmjs.com/package/asciidoctor-kroki) under the `latest-0` dist-tag and to [rubygems.org](https://rubygems.org/gems/asciidoctor-kroki), using Trusted Publishing
- Create a GitHub release with the notes from the changelog and the JavaScript distribution archives

## Notes

The `latest` npm dist-tag and the latest GitHub release must keep pointing to the newest major version released from `main`.
That's why the npm package is published under `latest-0` and the GitHub release is not marked as the latest one.

Only `0.x.y` versions can be released from this branch, without prerelease.
