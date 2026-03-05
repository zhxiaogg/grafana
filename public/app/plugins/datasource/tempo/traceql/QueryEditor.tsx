import { css } from '@emotion/css';
import { defaults } from 'lodash';
import { SyntheticEvent, useState } from 'react';

import { CoreApp, GrafanaTheme2, QueryEditorProps } from '@grafana/data';
import { config, reportInteraction } from '@grafana/runtime';
import { Alert, Button, InlineLabel, TextLink, useStyles2 } from '@grafana/ui';
import { QueryHeaderSwitch } from '@grafana/plugin-ui';

import { TempoDatasource } from '../datasource';
import { defaultQuery, ExplainNode, MyDataSourceOptions, TempoQuery } from '../types';

import { ExplainPanel } from './ExplainPanel';

import { TempoQueryBuilderOptions } from './TempoQueryBuilderOptions';
import { TraceQLEditor } from './TraceQLEditor';

type EditorProps = {
  onClearResults: () => void;
};

type Props = EditorProps & QueryEditorProps<TempoDatasource, TempoQuery, MyDataSourceOptions>;

export function QueryEditor(props: Props) {
  const styles = useStyles2(getStyles);
  const query = defaults(props.query, defaultQuery);

  const EXPLAIN_KEY = 'TempoQueryEditorExplainDefault';
  const [explain, setExplain] = useState(window.localStorage.getItem(EXPLAIN_KEY) === 'true');
  const [explainPlan, setExplainPlan] = useState<ExplainNode | null>(null);
  const [explainError, setExplainError] = useState<string | null>(null);

  const onExplainChange = (e: SyntheticEvent<HTMLInputElement>) => {
    const checked = e.currentTarget.checked;
    window.localStorage.setItem(EXPLAIN_KEY, checked ? 'true' : 'false');
    setExplain(checked);
    if (!checked) {
      setExplainPlan(null);
      setExplainError(null);
    }
  };

  const onRunQuery = () => {
    props.onRunQuery();
    if (explain && query.query) {
      props.datasource
        .explainQuery(query.query, props.range)
        .then((resp) => {
          setExplainPlan(resp.plan ?? null);
          setExplainError(null);
        })
        .catch((err: unknown) => {
          setExplainError(err instanceof Error ? err.message : 'Failed to fetch explain plan');
          setExplainPlan(null);
        });
    }
  };

  const [showCopyFromSearchButton, setShowCopyFromSearchButton] = useState(() => {
    const genQuery = props.datasource.languageProvider.generateQueryFromFilters({
      traceqlFilters: query.filters || [],
    });
    return genQuery === query.query || genQuery === '{}';
  });

  const alertingWarning = (
    <Alert title="Tempo metrics is an experimental feature" severity="warning">
      Please note that TraceQL metrics is an experimental feature and should not be used in production. Read more about
      it in{' '}
      <TextLink external href="https://grafana.com/docs/tempo/latest/operations/traceql-metrics/">
        documentation
      </TextLink>
      .
    </Alert>
  );
  const inAlerting = props.app === CoreApp.UnifiedAlerting || props.app === CoreApp.CloudAlerting;

  return (
    <>
      {inAlerting && alertingWarning}
      <InlineLabel>
        Build complex queries using TraceQL to select a list of traces.{' '}
        <TextLink external href="https://grafana.com/docs/tempo/latest/traceql/">
          Documentation
        </TextLink>
      </InlineLabel>
      {!showCopyFromSearchButton && (
        <div className={styles.copyContainer}>
          <span>Continue editing the query from the Search tab?</span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              reportInteraction('grafana_traces_copy_to_traceql_clicked', {
                app: props.app ?? '',
                grafana_version: config.buildInfo.version,
                location: 'traceql_tab',
              });

              props.onClearResults();
              props.onChange({
                ...query,
                query: props.datasource.languageProvider.generateQueryFromFilters({
                  traceqlFilters: query.filters || [],
                }),
              });
              setShowCopyFromSearchButton(true);
            }}
            style={{ marginLeft: '10px' }}
          >
            Copy query from Search
          </Button>
        </div>
      )}
      <QueryHeaderSwitch label="Explain query" value={explain} onChange={onExplainChange} />
      <TraceQLEditor
        placeholder="Enter a TraceQL query or trace ID (run with Shift+Enter)"
        query={query}
        onChange={props.onChange}
        datasource={props.datasource}
        onRunQuery={onRunQuery}
        range={props.range}
      />
      <div className={styles.optionsContainer}>
        <TempoQueryBuilderOptions
          query={query}
          onChange={props.onChange}
          searchStreaming={props.datasource.isStreamingSearchEnabled() ?? false}
          metricsStreaming={props.datasource.isStreamingMetricsEnabled() ?? false}
          app={props.app}
        />
      </div>
      {explain && explainError && (
        <Alert title="Failed to load explain plan" severity="warning">
          {explainError}
        </Alert>
      )}
      {explain && explainPlan && <ExplainPanel root={explainPlan} />}
    </>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  optionsContainer: css({
    marginTop: '10px',
  }),
  copyContainer: css({
    backgroundColor: theme.colors.background.secondary,
    padding: theme.spacing(0.5, 1),
    fontSize: theme.typography.body.fontSize,
  }),
});
