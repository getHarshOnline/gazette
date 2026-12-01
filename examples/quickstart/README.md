# Direct Gazette quickstart

This disposable example proves that the standalone `gazette` command can build a one-site workspace from exact pinned Git inputs. It creates a minimal Theme and authored page in a temporary repository, compiles the shared model, keeps the fresh local HTML and verifies the result.

From the Gazette repository root:

```sh
sh examples/quickstart/run.sh
```

By default the script runs the workspace's `gazette` binary through Cargo. Cargo finds the built binary itself, so your `CARGO_TARGET_DIR` and Cargo configuration apply.

Pass an existing Gazette executable as the first argument to skip the build:

```sh
sh examples/quickstart/run.sh /absolute/path/to/gazette
```

The example deliberately uses no Pale runtime, database, network, provider account, push or deployment. Its temporary output stays private and includes draft pages. Passing the example proves direct local compilation; it does not prove public admission, technical certification or publisher authority.

The script removes its disposable directory on ordinary exit and handled signals. A host crash can leave that private temporary directory behind, and it is the only thing to clean up. Inspect or delete it yourself; a rerun creates a fresh directory and leaves the old one alone.
