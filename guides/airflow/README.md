# Apache Airflow Guide (3.x)

Reference documentation for Apache Airflow 3.x DAG development best practices. Latest stable release **3.4.1** ([Airflow documentation](https://airflow.apache.org/docs/apache-airflow/stable/), checked 2026-12-31).

## Source

Based on [Apache Airflow 3.x official documentation](https://airflow.apache.org/docs/apache-airflow/stable/) and [Astronomer best practices](https://docs.astronomer.io/).

## Airflow 3.x Key Changes

| Change | Details |
|--------|---------|
| SDK namespace | `from airflow.sdk import DAG, task, Asset` |
| Task Execution (AIP-72) | Isolated subprocess execution via Execution API Server |
| Metadata database | Task code cannot access the metadata database directly |
| Asset (was Dataset) | Data-aware scheduling primitive renamed |
| Context cleanup | `execution_date` → `dag_run.logical_date` |
| New UI | React-based web interface |
| TaskFlow API | `@task` is the default pattern for Python tasks |

## Categories

| Priority | Category | Impact |
|----------|----------|--------|
| 1 | DAG Authoring (airflow.sdk) | CRITICAL |
| 2 | TaskFlow API & Dynamic Mapping | CRITICAL |
| 3 | Testing (dag.test()) | HIGH |
| 4 | Scheduling & Assets | HIGH |
| 5 | Connections & Variables | MEDIUM |
| 6 | Monitoring & Deadline Alerts | MEDIUM |
| 7 | Performance Optimization | LOW-MEDIUM |
| 8 | 2.x → 3.x Migration | HIGH |

## Usage

This guide is referenced by:
- **Agent**: de-airflow-expert
- **Skill**: airflow-best-practices

## External Resources

- [Airflow 3.x Official Docs](https://airflow.apache.org/docs/apache-airflow/stable/)
- [Airflow 3.x Best Practices](https://airflow.apache.org/docs/apache-airflow/stable/best-practices.html)
- [Airflow Task SDK](https://airflow.apache.org/docs/apache-airflow/stable/authoring-and-scheduling/index.html)
- [Airflow TaskFlow API](https://airflow.apache.org/docs/apache-airflow/stable/core-concepts/taskflow.html)
- [Migration Guide 2.x → 3.x](https://airflow.apache.org/docs/apache-airflow/stable/installation/upgrading_to_airflow3.html)
- [Astronomer Docs](https://docs.astronomer.io/)
