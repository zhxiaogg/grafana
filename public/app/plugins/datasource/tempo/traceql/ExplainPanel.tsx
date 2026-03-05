import { css } from '@emotion/css';
import { useState } from 'react';

import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2 } from '@grafana/ui';

import { ExplainNode } from '../types';

interface Props {
  node: ExplainNode;
  depth?: number;
}

function ExplainTreeNode({ node, depth = 0 }: Props) {
  const styles = useStyles2(getStyles);
  const [collapsed, setCollapsed] = useState(false);
  const hasChildren = node.children && node.children.length > 0;

  return (
    <div className={styles.node} style={{ paddingLeft: depth * 16 }}>
      <div className={styles.nodeHeader} onClick={() => hasChildren && setCollapsed(!collapsed)}>
        {hasChildren && <span className={styles.toggle}>{collapsed ? '▶' : '▼'}</span>}
        <span className={styles.nodeName}>{node.name}</span>
        {node.detail !== node.name && <span className={styles.nodeDetail}>{node.detail}</span>}
      </div>
      {!collapsed && hasChildren && node.children!.map((child, i) => <ExplainTreeNode key={i} node={child} depth={depth + 1} />)}
    </div>
  );
}

interface ExplainPanelProps {
  root: ExplainNode;
}

export function ExplainPanel({ root }: ExplainPanelProps) {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.container}>
      <div className={styles.title}>Logical Query Plan</div>
      <ExplainTreeNode node={root} />
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  container: css({
    backgroundColor: theme.colors.background.secondary,
    borderRadius: theme.shape.radius.default,
    padding: theme.spacing(1, 2),
    marginTop: theme.spacing(1),
    fontFamily: theme.typography.fontFamilyMonospace,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  title: css({
    fontFamily: theme.typography.fontFamily,
    fontSize: theme.typography.bodySmall.fontSize,
    fontWeight: theme.typography.fontWeightBold,
    color: theme.colors.text.secondary,
    marginBottom: theme.spacing(0.5),
  }),
  node: css({
    lineHeight: '1.6',
  }),
  nodeHeader: css({
    display: 'flex',
    alignItems: 'baseline',
    gap: theme.spacing(0.5),
    cursor: 'pointer',
    '&:hover': {
      color: theme.colors.text.primary,
    },
  }),
  toggle: css({
    fontSize: '10px',
    color: theme.colors.text.secondary,
    width: '12px',
    flexShrink: 0,
  }),
  nodeName: css({
    fontWeight: theme.typography.fontWeightBold,
    color: theme.colors.text.primary,
  }),
  nodeDetail: css({
    color: theme.colors.text.secondary,
    marginLeft: theme.spacing(0.5),
  }),
});
