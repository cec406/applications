# applications

Browser-based applications for shop operations and business workflows. Both projects use JavaScript and Node.js and can work against browser-local data or a local server.

**[Live engineering portfolio](https://grizzlyse.com/portfolio/#grizzworks) · [Apps and dashboards catalog](https://grizzlyse.com/projects/#tools) · [GitHub evidence index](https://github.com/cec406/Projects)**

## Projects

| Project | Overview | Explore |
| --- | --- | --- |
| **GrizzWorks** | Shop operations and ERP: work orders, jobs, invoicing, inventory, and reports, with shared posting rules across the live app and browser demo. | [Seeded demo](https://grizzlyse.com/dashboard/?demo=1#/workorders) · [Deployment docs](dashboard/README.md) · [Posting logic](dashboard/shared/erp.js) · [Tests](dashboard/tests/erp.test.js) |
| **Shop Ops** | Equipment drop-off and pickup, notes, and a wall display. The local app imports legacy CSVs and can sync across a trusted LAN. | [Project README](MTMAdash/README.md) · [CSV migration code](MTMAdash/shared/legacy.js) · [Tests](MTMAdash/tests/) |

## Production and demos

The public GrizzWorks browser demo uses fictional data; it is not a production deployment. To evaluate migration safely, see the [disposable GrizzWorks migration rehearsal](https://github.com/cec406/Projects/tree/main/grizzworks-migration). In a local workspace that also operates live containers, keep production configuration and data separate: do not run reset, restore, or service commands against a live environment.

**Before pushing:** Changes under `dashboard/` or `MTMAdash/`, including documentation, match the respective container workflows. A push to `main` or `master` can run tests and publish images if they pass. Review the workflows and deployment/update process before pushing; a change to this root README alone does not match those path filters.

## More work

[Engineering portfolio](https://github.com/cec406/Projects) · [Live website and training apps](https://github.com/cec406/grizzlyse) · [Cybersecurity utilities](https://github.com/cec406/Cyber) · [Python applications and games](https://github.com/cec406/Python-applications) · [GitHub profile](https://github.com/cec406)

Recruiting inquiries: [cclark@grizzlyse.com](mailto:cclark@grizzlyse.com).