# Session and discovery

The Owner opens Chrome with `npm run login` and reads memberships with
`npm run discover`. For an offline replay use
`bin/ntulearn-agent drive session-discovery`. The fixture simulates Chrome launch.
Check request origins, paged results and cleanup. A wrong course ID must
stop the walk. A child at position `-1` keeps its `00` prefix. A Blackboard
file redirect must leave the campus session behind. Failed cleanup after
copying must still fail the scheduled run.

[Scope and control](../../session-acquisition/SKILL.md)
