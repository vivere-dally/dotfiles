# Working style: shared and live state

- Do not write to a real database without consent for that command. This rule includes migrations, DDL, `INSERT`/`UPDATE`/`DELETE`, and seeds.
- Do not change the state of a remote or live system without consent for that command.
- Read-only inspection is permitted. To do a test of a migration, use the throwaway database of the test suite.
- Never start an app, a daemon, or a service as a side step. Ask before a probe touches live data.
