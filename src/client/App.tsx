import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Alert,
  App as AntApp,
  AutoComplete,
  Button,
  Card,
  Collapse,
  ConfigProvider,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Layout,
  Menu,
  Modal,
  Pagination,
  Popconfirm,
  Segmented,
  Select,
  Skeleton,
  Space,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { FormInstance, TableColumnsType } from 'antd';
import {
  ApiOutlined,
  ArrowDownOutlined,
  ArrowRightOutlined,
  ArrowUpOutlined,
  BookOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CodeOutlined,
  CloudServerOutlined,
  CopyOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  DesktopOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  FileTextOutlined,
  GithubOutlined,
  LoginOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MessageOutlined,
  MinusCircleOutlined,
  MoonOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  SunOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import {
  CHATBOT_PLUGIN_TYPE,
  DEFAULT_NON_MENTION_REPLY_RATE,
} from '../shared/types';
import type {
  BotAccountRecord,
  CommandRecord,
  ConversationLog,
  DatabaseSetupStatus,
  ExtensionRecord,
  GroupRecord,
  JsonObject,
  Language,
  LibraryKind,
  LibraryRecord,
  ModelPriceRecord,
  PluginFieldDefinition,
  PluginRecord,
  PolicyRecord,
  PolicyType,
  ProjectMemoryRecord,
  MemoryType,
  ProviderKind,
  ProviderRecord,
  ScheduleRecord,
} from '../shared/types';
import { BUILTIN_CHAT_COMMANDS } from '../shared/commands';
import { MEMORY_CONTEXT_OPTIONS } from '../shared/memory-context';
import { buildCron, CRON_BUILDER_DEFAULTS, describeCron, parseCronBuilder, type CronBuilderMode, type CronBuilderOptions } from '../shared/schedules';
import {
  chatProtocolCredentialFields,
  chatProtocolDefinition,
  chatProtocolLabel,
  chatProtocols,
  conversationFields,
  conversationIdList,
  DEFAULT_IDENTITY_TOOL_NAMES,
  defaultFieldValues,
  normalizeFieldValues,
  pluginDefinition,
  pluginDefinitions,
  policyFields,
} from '../shared/plugin-catalog';
import { IMAGE_MODEL_PRICE_CHECKED_AT, MEDIA_MODEL_PRICE_CHECKED_AT, MODEL_PRICE_CHECKED_AT, MODEL_PRICE_PRESETS } from '../shared/model-pricing';
import { LanguageProvider, useI18n } from './i18n';
import { ThemeProvider, useTheme, type ThemeMode } from './theme';
import { ApiError, api } from './api';
import type { PublicStatus } from './api';
import type { CapabilitySourceItem, ChatbotConversationStatus, ChatbotConversationStats, ChatbotConversationStatsPoint, ChatbotConversationSummary, ChatbotMemeSummary, ChatbotSlangCandidate, ChatbotVoiceSummary, ChatbotWake, ConversationMemoryItem, ConversationMemoryInput } from './api';

const { Title, Text, Paragraph } = Typography;
const { Sider, Content } = Layout;

type AdminPage = 'overview' | 'plugins' | 'accounts' | 'groups' | 'conversations' | 'providers' | 'prices' | 'budgets' | 'identities' | 'dialogs' | 'voices' | 'memory-policies' | 'skills' | 'mcps' | 'rules' | 'tools' | 'schedules' | 'commands' | 'extensions' | 'access';
type ConversationView = 'status' | 'approvals' | 'logs' | 'statistics' | 'memories';
type Route = { kind: 'home' } | { kind: 'login' } | { kind: 'setup' } | { kind: 'status' } | { kind: 'admin'; page: AdminPage; view?: ConversationView };
type LibraryData = Record<LibraryKind, LibraryRecord[]>;
type LogFilters = { q?: string; pluginId?: string; openid?: string; accountId?: string; groupId?: string; from?: string; to?: string };

const libraryNames: Record<LibraryKind, string> = { skills: '技能', mcps: 'MCP', rules: '规则' };
const pageTitles: Record<AdminPage, { title: string; eyebrow: string; description: string }> = {
  overview: { title: '运行总览', eyebrow: 'CONTROL ROOM / 01', description: '按 01 → 05 检查配置：AI、账号、群聊策略与运行状态。' },
  plugins: { title: '插件管理', eyebrow: 'RUNTIME / PLUGINS', description: '管理插件逻辑与技术默认值。' },
  accounts: { title: '平台账号', eyebrow: 'RUNTIME / ACCOUNTS', description: '配置机器人账号凭据与账号范围内的共享项目记忆。' },
  groups: { title: '群聊管理', eyebrow: 'RUNTIME / GROUPS', description: '绑定群聊或私聊，选择复用策略，只保留此群独有的覆盖。' },
  conversations: { title: '会话管理', eyebrow: 'RUNTIME / SESSIONS', description: '查看连接状态、待审批操作、聊天记录与记忆；临时控制只作用于当前会话。' },
  providers: { title: '模型接口', eyebrow: 'MODEL / INTERFACES', description: '按文本、视频、语音分类管理 API 地址、密钥、模型与默认模型。' },
  prices: { title: '模型价格', eyebrow: 'MODEL / PRICING', description: '登记文本与图像模型单价、来源和价格核对日期。' },
  budgets: { title: '费用限制', eyebrow: 'MODEL / BUDGETS', description: '集中管理可复用预算，群聊只选择费用策略。' },
  identities: { title: '身份策略', eyebrow: 'MODEL / IDENTITY', description: '集中定义人设、基础规则、聊天模型与能力授权。' },
  dialogs: { title: '对话策略', eyebrow: 'MODEL / DIALOG', description: '控制模型流式响应、工具轮数与回复方式。' },
  voices: { title: '语音策略', eyebrow: 'MODEL / VOICE', description: '配置语音合成参数；未选择语音策略表示关闭。' },
  'memory-policies': { title: '记忆策略', eyebrow: 'MODEL / MEMORY', description: '集中管理会话记忆模式、容量与保留期限。' },
  skills: { title: '可用技能', eyebrow: 'MODEL / CAPABILITIES', description: '编辑可复用技能内容；授权在身份策略中管理。' },
  mcps: { title: '模型协议', eyebrow: 'MODEL / CAPABILITIES', description: '管理远端服务与认证；授权在身份策略中管理。' },
  rules: { title: '约束规则', eyebrow: 'MODEL / CAPABILITIES', description: '编辑可复用规则；授权在身份策略中管理。' },
  tools: { title: '调用工具', eyebrow: 'MODEL / CAPABILITIES', description: '管理内置工具及安全配置；身份策略决定授权范围。' },
  schedules: { title: '定时任务', eyebrow: 'RUNTIME / SCHEDULES', description: '按 Cron 表达式定时发送消息、触发提示词、命令或扩展插件。' },
  commands: { title: '命令管理', eyebrow: 'RUNTIME / COMMANDS', description: '查看内置命令，并添加提示词命令或插件命令。' },
  extensions: { title: '扩展插件', eyebrow: 'RUNTIME / EXTENSIONS', description: '通过 HTTP 或自定义 JavaScript 扩展群聊行为。' },
  access: { title: '接入模式', eyebrow: 'RUNTIME / ACCESS', description: '选择 QQ 事件接收方式与消息处理通道，并控制公开监控面板。' },
};

const SKILL_HUB_OPTIONS = [
  { value: 'all', label: '全部来源' },
  { value: 'palebluedot', label: 'SkillHub 原版' },
  { value: 'skillhub-cn', label: 'SkillHub 国内' },
] as const;

function currentRoute(): Route {
  const path = window.location.hash.slice(1);
  if (path) {
    if (path === '/setup') return { kind: 'setup' };
    if (path === '/login') return { kind: 'login' };
    if (path === '/status') return { kind: 'status' };
    if (path.startsWith('/admin')) {
      const [, , requestedPage, requestedView] = path.split('/');
      const valid = (Object.keys(pageTitles) as AdminPage[]).filter((page) => page !== 'plugins') as AdminPage[];
      const page = requestedPage === 'integrations' ? 'providers' : requestedPage === 'logs' ? 'conversations' : requestedPage as AdminPage;
      const view = requestedPage === 'logs' ? 'logs' : requestedPage === 'conversations' && ['status', 'approvals', 'logs', 'statistics', 'memories'].includes(requestedView) ? requestedView as ConversationView : undefined;
      return { kind: 'admin', page: valid.includes(page) ? page : 'overview', view };
    }
    return { kind: 'home' };
  }
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  return pathname === '/setup' ? { kind: 'setup' } : pathname === '/status' ? { kind: 'status' } : { kind: 'home' };
}

function go(path: string) {
  window.location.hash = path;
}

function prettyDate(value?: string | number, language: Language = 'zh') {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function formatError(error: unknown) {
  return error instanceof Error ? error.message : '请求失败，请稍后重试';
}

function parseTimestamp(value?: string) {
  if (!value) return undefined;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function policyName(policies: PolicyRecord[], type: PolicyType, id?: string): string {
  return policies.find((item) => item.type === type && item.id === id)?.name ?? '';
}

function providerKind(provider: ProviderRecord): ProviderKind {
  return provider.kind ?? 'text';
}

function enabledProviders(providers: ProviderRecord[], kind: ProviderKind): ProviderRecord[] {
  return providers.filter((item) => item.enabled && providerKind(item) === kind);
}

const policyTypeNames: Record<PolicyType, string> = { dialog: '对话策略', voice: '语音策略', identity: '身份策略', memory: '记忆策略', cost: 'AI 费用策略' };

function StatusTag({ enabled }: { enabled: boolean }) {
  const { tr } = useI18n();
  return <Tag className={`status-tag ${enabled ? 'status-on' : 'status-off'}`} bordered={false}>{enabled ? tr('运行中') : tr('已停用')}</Tag>;
}

function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <span className={`brand-mark${compact ? ' brand-mark-compact' : ''}`} aria-label="NoneBotMaker">
      <span className="brand-glyph" aria-hidden="true"><i /><i /><i /><i /></span>
      {!compact && <span className="brand-wordmark">NONEBOT<span>MAKER</span></span>}
    </span>
  );
}

function ThemeSwitch() {
  const { mode, setMode } = useTheme();
  const { tr } = useI18n();
  return (
    <Segmented
      className="theme-switch"
      size="small"
      value={mode}
      onChange={(value) => setMode(value as ThemeMode)}
      options={[
        { value: 'light', icon: <SunOutlined />, tooltip: tr('亮色模式') },
        { value: 'dark', icon: <MoonOutlined />, tooltip: tr('暗色模式') },
        { value: 'system', icon: <DesktopOutlined />, tooltip: tr('跟随系统') },
      ]}
      aria-label={tr('界面主题')}
    />
  );
}

function LandingPage() {
  return (
    <main className="landing-shell">
      <header className="landing-header">
        <a className="brand-link" href="#/" aria-label="NoneBotMaker 首页"><BrandMark /></a>
        <nav className="landing-nav" aria-label="主导航">
          <a href="#features">平台能力</a>
          <a href="https://github.com/PIKACHUIM/NoneBotMaker" target="_blank" rel="noreferrer">源代码 <ArrowUpOutlined /></a>
          <ThemeSwitch />
          <Button type="primary" icon={<LoginOutlined />} href="#/login">管理员登录</Button>
        </nav>
      </header>

      <section className="landing-hero">
        <div className="hero-copy">
          <div className="eyebrow"><span className="eyebrow-line" /> SERVERLESS BOT STUDIO <span className="eyebrow-index">01 / 04</span></div>
          <h1>NoneBotMaker<br /><span>自托管机器人管理台</span></h1>
          <p className="hero-lead">管理插件、平台账号和群聊策略，可部署到 Cloudflare Workers、EdgeOne 和阿里云 ESA。</p>
          <div className="hero-actions">
            <Button type="primary" size="large" icon={<LoginOutlined />} href="#/login">进入管理台</Button>
            <a className="text-link" href="https://github.com/PIKACHUIM/NoneBotMaker" target="_blank" rel="noreferrer"><GithubOutlined /> 查看开源项目 <ArrowRightOutlined /></a>
          </div>
          <div className="hero-meta">
            <div><span className="meta-label">RUNTIME</span><strong>EDGE / SERVERLESS</strong></div>
            <div><span className="meta-label">PLUGIN</span><strong>TYPESCRIPT FIRST</strong></div>
            <div><span className="meta-label">CONTROL</span><strong>SELF-HOSTED</strong></div>
          </div>
        </div>
        <div className="hero-visual" aria-label="机器人运行结构示意图">
          <div className="visual-topline"><span>RUNTIME MAP</span><span>NBM / 2026</span></div>
          <div className="runtime-map">
            <div className="map-node map-node-plugin"><CodeOutlined /><span>PLUGIN</span><small>chatbot / ts</small></div>
            <div className="map-link map-link-a"><i /></div>
            <div className="map-node map-node-account"><RobotOutlined /><span>ACCOUNT</span><small>multi-instance</small></div>
            <div className="map-link map-link-b"><i /></div>
            <div className="map-node map-node-group"><TeamOutlined /><span>GROUP</span><small>policy / model</small></div>
            <div className="map-orbit orbit-one" /><div className="map-orbit orbit-two" />
            <div className="map-core"><BrandMark compact /><span>CONTROL<br />PLANE</span></div>
          </div>
          <div className="visual-legend"><span><i className="legend-dot" /> CONFIGURED FLOW</span><span>01 PLUGIN → N ACCOUNTS → N GROUPS</span></div>
          <div className="visual-coordinate">36° 04′ 28″ N&nbsp;&nbsp; / &nbsp;&nbsp;118° 22′ 11″ E</div>
        </div>
      </section>

      <section className="landing-strip" id="features" aria-label="核心能力">
        <div className="strip-heading"><span>平台能力</span></div>
        <article><span className="feature-index">A / EXTENSION</span><CodeOutlined /><h2>插件可控</h2><p>插件、实例与群聊策略分层管理，启停状态一目了然。</p></article>
        <article><span className="feature-index">B / INTELLIGENCE</span><ThunderboltOutlined /><h2>模型可换</h2><p>为每个群聊选择供应商与模型，成本参数独立配置。</p></article>
        <article><span className="feature-index">C / EDGE</span><CloudServerOutlined /><h2>边缘部署</h2><p>围绕 Serverless 运行设计，让配置与运行环境保持贴近。</p></article>
        <div className="strip-footer"><span>OPEN SOURCE / TYPESCRIPT</span><a href="https://github.com/PIKACHUIM/NoneBotMaker" target="_blank" rel="noreferrer">EXPLORE REPOSITORY <ArrowRightOutlined /></a></div>
      </section>
      <footer className="landing-footer"><BrandMark compact /><span>NONEBOTMAKER / SERVERLESS BOT STUDIO</span><span>BUILT FOR THE EDGE</span></footer>
    </main>
  );
}

function LoginPage({ onSuccess }: { onSuccess: () => void }) {
  const [form] = Form.useForm<{ password: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (values: { password: string }) => {
    setBusy(true);
    setError('');
    try {
      await api.login(values.password);
      onSuccess();
    } catch (reason) {
      setError(formatError(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login-shell">
      <header className="login-header"><a className="brand-link" href="#/"><BrandMark /></a><div className="login-header-actions"><ThemeSwitch /><a href="#/" className="back-link">返回首页 <ArrowRightOutlined /></a></div></header>
      <div className="login-layout">
        <section className="login-context">
          <div className="eyebrow"><span className="eyebrow-line" /> AUTHENTICATED ACCESS <span className="eyebrow-index">ADMIN / 01</span></div>
          <h1>NoneBotMaker<br /><span>管理台</span></h1>
          <p>管理插件、机器人账号与群聊 AI 策略。所有配置通过服务端接口持久化。</p>
          <div className="login-seal"><SafetyCertificateOutlined /><span>仅授权管理员可访问</span><small>SESSION / HTTP-ONLY COOKIE</small></div>
        </section>
        <section className="login-panel" aria-labelledby="login-title">
          <div className="panel-index">ACCESS TERMINAL <span>AUTH-01</span></div>
          <div className="login-icon"><LoginOutlined /></div>
          <Title level={2} id="login-title">管理员登录</Title>
          <Paragraph>输入管理员密码以继续。</Paragraph>
          {error && <Alert className="form-alert" type="error" showIcon message={error} />}
          <Form form={form} layout="vertical" requiredMark={false} onFinish={submit}>
            <Form.Item name="password" label="管理员密码" rules={[{ required: true, message: '请输入管理员密码' }]}>
              <Input.Password size="large" autoComplete="current-password" placeholder="输入管理员密码" />
            </Form.Item>
            <Button block type="primary" size="large" htmlType="submit" loading={busy} icon={<LoginOutlined />}>验证并进入</Button>
          </Form>
          <Button type="link" href="/setup" className="setup-entry">首次部署？初始化数据库</Button>
          <div className="login-footnote"><span className="online-dot" /> SESSION COOKIE ENCRYPTED <span>HTTPS 推荐</span></div>
        </section>
      </div>
      <footer className="login-footer"><span>NONEBOTMAKER / ADMIN CONSOLE</span><a href="https://github.com/PIKACHUIM/NoneBotMaker" target="_blank" rel="noreferrer"><GithubOutlined /> GITHUB</a></footer>
    </main>
  );
}

function SetupPage() {
  const { tr } = useI18n();
  const [form] = Form.useForm<{ token: string }>();
  const [defaultsForm] = Form.useForm<{ token: string }>();
  const [status, setStatus] = useState<DatabaseSetupStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [seeded, setSeeded] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setChecking(true);
    setError('');
    try {
      setStatus(await api.setupStatus());
    } catch (reason) {
      setError(formatError(reason));
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const submit = async ({ token }: { token: string }) => {
    setBusy(true);
    setError('');
    try {
      setStatus(await api.initializeDatabase(token));
      form.resetFields();
    } catch (reason) {
      setError(formatError(reason));
    } finally {
      setBusy(false);
    }
  };

  const fillDefaults = async ({ token }: { token: string }) => {
    setSeeding(true); setSeeded(false); setError('');
    try {
      const result = await api.seedDefaults(token);
      if (result.seeded) { setSeeded(true); defaultsForm.resetFields(); await refresh(); }
    } catch (reason) { setError(formatError(reason)); }
    finally { setSeeding(false); }
  };

  const ready = status?.schemaReady === true;
  const connected = status?.databaseConfigured === true;

  return (
    <main className="login-shell setup-shell">
      <header className="login-header">
        <a className="brand-link" href="/" aria-label="NoneBotMaker 首页"><BrandMark /></a>
        <div className="login-header-actions"><ThemeSwitch /><a href="#/login" className="back-link">管理员登录 <ArrowRightOutlined /></a></div>
      </header>
      <div className="login-layout setup-layout">
        <section className="login-context">
          <div className="eyebrow"><span className="eyebrow-line" /> SYSTEM BOOTSTRAP <span className="eyebrow-index">SETUP / 00</span></div>
          <h1>初始化<br /><span>数据库</span></h1>
          <p>首次部署需要把基础表结构与迁移记录写入 D1。初始化脚本可重复执行，不会清空已有配置或对话数据。</p>
          <div className="setup-facts">
            <div><span>STORAGE</span><strong>D1 / SQLITE</strong></div>
            <div><span>TOKEN</span><strong>SYS_SECRET</strong></div>
            <div><span>EXECUTION</span><strong>IDEMPOTENT</strong></div>
          </div>
        </section>

        <section className="login-panel setup-panel" aria-labelledby="setup-title">
          <div className="panel-index">DATABASE BOOTSTRAP <span>SETUP-01</span></div>
          <div className="login-icon"><DatabaseOutlined /></div>
          <Title level={2} id="setup-title">数据库初始化</Title>
          <Paragraph>检查当前 D1 绑定并应用基础表结构。管理员密码由部署环境的 <code>SYS_PASSWD</code> 提供，不在此页面设置。</Paragraph>

          {error && <Alert className="form-alert" type="error" showIcon message={error} />}
          {checking && !status && <div className="setup-checking"><Spin size="small" /><span>正在检查数据库状态…</span></div>}

          {status && (
            <div className="setup-status">
              <div><span>D1 BINDING</span><Tag bordered={false} className={`setup-badge ${connected ? 'setup-badge-on' : 'setup-badge-off'}`}>{connected ? 'CONNECTED' : 'MISSING'}</Tag></div>
              <div><span>SCHEMA</span><Tag bordered={false} className={`setup-badge ${ready ? 'setup-badge-on' : 'setup-badge-wait'}`}>{ready ? 'READY' : 'PENDING'}</Tag></div>
              <div><span>MIGRATION LEDGER</span><strong>{status.pendingMigrations === 0 ? 'SYNCED' : `${status.pendingMigrations} PENDING`}</strong></div>
            </div>
          )}

          {status && !ready && status.missing.length > 0 && (
            <p className="setup-hint">待创建：{status.missing.join(' · ')}</p>
          )}

          {ready ? (
            <div className="setup-complete">
              <Alert type="success" showIcon message="数据库已就绪" description="基础表、对话日志表、chatbot 状态表与迁移记录均已写入。" />
              <Button block type="primary" size="large" href="#/login" icon={<LoginOutlined />}>前往管理员登录</Button>
            </div>
          ) : (
            <Form form={form} layout="vertical" requiredMark={false} onFinish={submit}>
              <Form.Item
                name="token"
                label="SYS_SECRET"
                rules={[{ required: true, message: '请输入 SYS_SECRET' }]}
              >
                <Input.Password size="large" autoComplete="off" placeholder="输入部署时配置的 SYS_SECRET" disabled={!connected} />
              </Form.Item>
              <Button block type="primary" size="large" htmlType="submit" loading={busy} disabled={!connected} icon={<DatabaseOutlined />}>执行初始化</Button>
            </Form>
          )}
          <div className="setup-defaults">
            <h3>{tr('补齐默认配置')}</h3>
            <p>{tr('需要管理员显式输入 SYS_SECRET，仅补缺默认身份、对话、语音、记忆、费用、模型价格和内置工具；不会覆盖已有手工配置，也不会创建收费供应商。')}</p>
            {seeded && <Alert type="success" showIcon message={tr('默认配置已补齐')} />}
            <Form form={defaultsForm} layout="vertical" onFinish={fillDefaults}>
              <Form.Item name="token" label="SYS_SECRET" rules={[{ required: true, message: tr('请输入 SYS_SECRET') }]}><Input.Password autoComplete="off" placeholder={tr('输入部署时配置的 SYS_SECRET')} /></Form.Item>
              <Button block htmlType="submit" loading={seeding}>{tr('显式补齐默认配置')}</Button>
            </Form>
          </div>
          <div className="login-footnote"><span className="online-dot" /> DATABASE / D1 <span>REFRESH TO RECHECK</span></div>
        </section>
      </div>
      <footer className="login-footer"><span>NONEBOTMAKER / DATABASE BOOTSTRAP</span><a href="https://github.com/PIKACHUIM/NoneBotMaker" target="_blank" rel="noreferrer"><GithubOutlined /> GITHUB</a></footer>
    </main>
  );
}

function AdminConsole({ page, view = 'status', onLogout }: { page: AdminPage; view?: ConversationView; onLogout: () => void }) {
  const { message } = AntApp.useApp();
  const { language, setLanguage, tr } = useI18n();
  const { resolved } = useTheme();
  const [mobileNav, setMobileNav] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [plugins, setPlugins] = useState<PluginRecord[]>([]);
  const [accounts, setAccounts] = useState<BotAccountRecord[]>([]);
  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [providers, setProviders] = useState<ProviderRecord[]>([]);
  const [prices, setPrices] = useState<ModelPriceRecord[]>([]);
  const [libraries, setLibraries] = useState<LibraryData>({ skills: [], mcps: [], rules: [] });
  const [policies, setPolicies] = useState<PolicyRecord[]>([]);
  const [tools, setTools] = useState<LibraryRecord[]>([]);
  const [schedules, setSchedules] = useState<ScheduleRecord[]>([]);
  const [commands, setCommands] = useState<CommandRecord[]>([]);
  const [extensions, setExtensions] = useState<ExtensionRecord[]>([]);
  const [memories, setMemories] = useState<ProjectMemoryRecord[]>([]);
  const [logs, setLogs] = useState<ConversationLog[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logsEnabled, setLogsEnabled] = useState<boolean | null>(null);
  const [logPage, setLogPage] = useState(1);
  const [logPageSize, setLogPageSize] = useState(20);
  const [logFilters, setLogFilters] = useState<LogFilters>({});
  const [filterForm] = Form.useForm<LogFilters>();

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);
  const handleError = useCallback((reason: unknown) => {
    const error = formatError(reason);
    setActionError(error);
    message.error(error);
  }, [message]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    setActionError('');
    const load = async () => {
      try {
        switch (page) {
          case 'overview': {
            const [pluginData, accountData, groupData, providerData, policyData] = await Promise.all([
              api.listPlugins(), api.listAccounts(), api.listGroups(), api.listProviders(), api.listPolicies(),
            ]);
            if (!active) return;
            setPlugins(pluginData); setAccounts(accountData); setGroups(groupData); setProviders(providerData); setPolicies(policyData);
            break;
          }
          case 'plugins': setPlugins(await api.listPlugins()); break;
          case 'accounts': {
            const [pluginData, accountData] = await Promise.all([api.listPlugins(), api.listAccounts()]);
            const memoryData = await Promise.all(accountData.map((account) => api.listProjectMemories(account.id)));
            if (!active) return;
            setPlugins(pluginData); setAccounts(accountData); setMemories(memoryData.flat());
            break;
          }
          case 'groups': {
            const [groupData, accountData, pluginData, providerData, policyData, toolData] = await Promise.all([
              api.listGroups(), api.listAccounts(), api.listPlugins(), api.listProviders(), api.listPolicies(), api.listTools(),
            ]);
            if (!active) return;
            setGroups(groupData); setAccounts(accountData); setPlugins(pluginData); setProviders(providerData); setPolicies(policyData); setTools(toolData);
            break;
          }
          case 'conversations': {
            const [groupData, accountData] = await Promise.all([api.listGroups(), api.listAccounts()]);
            if (!active) return;
            setGroups(groupData); setAccounts(accountData);
            if (view !== 'logs') break;
            // Conversation records are read from the same endpoint as the legacy logs route.
            const result = await api.listLogs({ page: logPage, pageSize: logPageSize, q: logFilters.q, pluginId: logFilters.pluginId,
              openid: logFilters.openid, accountId: logFilters.accountId, groupId: logFilters.groupId,
              from: parseTimestamp(logFilters.from), to: parseTimestamp(logFilters.to) });
            if (!active) return;
            setLogs(result.items); setLogsTotal(result.total); setLogsEnabled(result.enabled);
            setPlugins(await api.listPlugins());
            break;
          }
          case 'providers': setProviders(await api.listProviders()); break;
          case 'prices': setPrices(await api.listPrices()); break;
          case 'budgets': case 'dialogs': case 'voices': case 'memory-policies': case 'identities': {
            const [providerData, skillData, mcpData, ruleData, policyData, toolData] = await Promise.all([
              api.listProviders(), api.listLibraries('skills'), api.listLibraries('mcps'), api.listLibraries('rules'), api.listPolicies(), api.listTools(),
            ]);
            if (!active) return;
            setProviders(providerData); setLibraries({ skills: skillData, mcps: mcpData, rules: ruleData }); setPolicies(policyData); setTools(toolData);
            break;
          }
          case 'skills': case 'mcps': case 'rules': {
            setLibraries({ skills: await api.listLibraries('skills'), mcps: await api.listLibraries('mcps'), rules: await api.listLibraries('rules') });
            break;
          }
          case 'tools': {
            const [toolData, providerData, priceData] = await Promise.all([api.listTools(), api.listProviders(), api.listPrices()]);
            if (!active) return;
            setTools(toolData); setProviders(providerData); setPrices(priceData);
            break;
          }
          case 'schedules': {
            const [scheduleData, groupData, extensionData] = await Promise.all([api.listSchedules(), api.listGroups(), api.listExtensions()]);
            if (!active) return;
            setSchedules(scheduleData); setGroups(groupData); setExtensions(extensionData);
            break;
          }
          case 'commands': {
            const [commandData, extensionData] = await Promise.all([api.listCommands(), api.listExtensions()]);
            if (!active) return;
            setCommands(commandData); setExtensions(extensionData);
            break;
          }
          case 'extensions': {
            setExtensions(await api.listExtensions());
            break;
          }
        }
      } catch (reason) {
        if (active) setLoadError(formatError(reason));
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [page, view, refreshKey, logPage, logPageSize, logFilters]);

  const navItems = [
    { key: 'overview', icon: <BookOutlined />, label: tr('运行总览') },
    { key: 'platform', icon: <CloudServerOutlined />, label: tr('运行平台'), children: [
      { key: 'accounts', icon: <RobotOutlined />, label: tr('平台账号') },
      { key: 'access', icon: <SettingOutlined />, label: tr('接入模式') },
      { key: 'groups', icon: <TeamOutlined />, label: tr('群聊管理') },
      { key: 'conversations', icon: <MessageOutlined />, label: tr('会话管理') },
      { key: 'schedules', icon: <ClockCircleOutlined />, label: tr('定时任务') },
      { key: 'commands', icon: <CodeOutlined />, label: tr('命令管理') },
      { key: 'logs', icon: <FileTextOutlined />, label: tr('对话日志') },
    ] },
    { key: 'interfaces', icon: <ApiOutlined />, label: tr('接口管理'), children: [
      { key: 'providers', label: tr('模型接口') }, { key: 'prices', label: tr('模型价格') }, { key: 'budgets', label: tr('费用策略') },
    ] },
    { key: 'strategies', icon: <ThunderboltOutlined />, label: tr('策略管理'), children: [
      { key: 'identities', label: tr('身份策略') }, { key: 'dialogs', label: tr('对话策略') },
      { key: 'voices', label: tr('语音策略') }, { key: 'memory-policies', label: tr('记忆策略') },
    ] },
    { key: 'capabilities', icon: <ToolOutlined />, label: tr('能力管理'), children: [
      { key: 'skills', label: tr('可用技能') }, { key: 'mcps', label: tr('模型协议') }, { key: 'rules', label: tr('约束规则') }, { key: 'tools', label: tr('调用工具') }, { key: 'extensions', label: tr('扩展插件') },
    ] },
  ];
  const [openMenus, setOpenMenus] = useState<string[]>(['platform', 'interfaces', 'strategies', 'capabilities']);
  const title = pageTitles[page];
  const setPage = (key: string) => {
    setMobileNav(false);
    go(`/admin/${key}`);
  };
  const setNav = (key: string) => {
    setMobileNav(false);
    go(key === 'logs' ? '/admin/conversations/logs' : `/admin/${key}`);
  };
  const selectedNavKey = page === 'conversations' && view === 'logs' ? 'logs' : page;
  const logout = async () => {
    try { await api.logout(); } catch (reason) { handleError(reason); }
    onLogout();
  };

  return (
    <Layout className="admin-layout">
      <Sider className={`admin-sider${mobileNav ? ' admin-sider-open' : ''}`} width={252} theme={resolved === 'dark' ? 'dark' : 'light'} aria-label={tr('管理台导航')}>
        <a className="sider-brand" href="#/admin/overview"><BrandMark /></a>
        <div className="workspace-label"><span className="workspace-dot" /> LOCAL CONTROL PLANE</div>
        <Menu mode="inline" selectedKeys={[selectedNavKey]} openKeys={openMenus} onOpenChange={setOpenMenus} items={navItems} onClick={({ key }) => setNav(key)} className="admin-menu" />
        <div className="sider-bottom">
          <div className="sider-status"><span className="online-dot" /><span>{tr('管理会话已验证')}</span><span className="sider-status-meta">SECURE</span></div>
          <button type="button" className="logout-button" onClick={() => void logout()}><LogoutOutlined /> {tr('退出管理台')}</button>
          <div className="sider-version"><span>NONEBOTMAKER</span><span>CONSOLE / 0.2</span></div>
        </div>
      </Sider>
      {mobileNav && <button type="button" aria-label={tr('关闭导航')} className="nav-backdrop" onClick={() => setMobileNav(false)} />}
      <Layout className="admin-main-layout">
        <header className="admin-topbar">
          <button type="button" aria-label={tr('打开导航菜单')} className="mobile-menu-button" onClick={() => setMobileNav(true)}><MenuFoldOutlined /></button>
          <div className="breadcrumbs"><span>CONTROL PLANE</span><span>/</span><strong>{tr(title.title)}</strong></div>
          <div className="topbar-right">
            <ThemeSwitch />
            <Segmented
              className="language-switch"
              size="small"
              value={language}
              onChange={(value) => setLanguage(value as Language)}
              options={[{ label: '中', value: 'zh' }, { label: 'EN', value: 'en' }]}
              aria-label={tr('选择语言')}
            />
            <span className="topbar-health"><i /> API SESSION ACTIVE</span>
            <Tooltip title={tr('刷新当前数据')}><Button type="text" aria-label={tr('刷新当前数据')} icon={<ReloadOutlined />} onClick={refresh} /></Tooltip>
            <a href="#/" className="topbar-home">{tr('公开首页')} <ArrowRightOutlined /></a>
          </div>
        </header>
        <Content className="admin-content">
          <div className="page-heading">
            <div><div className="eyebrow"><span className="eyebrow-line" /> {title.eyebrow}</div><Title level={1}>{tr(title.title)}</Title><Paragraph>{tr(title.description)}</Paragraph></div>
            <div className="page-heading-actions"><span className="sync-stamp">LAST REQUEST<br /><b>LIVE API DATA</b></span></div>
          </div>
          {actionError && <Alert className="action-alert" type="error" showIcon closable onClose={() => setActionError('')} message={actionError} />}
          {loading ? <div className="page-loading" role="status" aria-label={tr('正在读取服务端配置…')}><span>{tr('正在读取服务端配置…')}</span><div className="page-skeleton"><Skeleton active title paragraph={{ rows: 3 }} /><Skeleton active title paragraph={{ rows: 2 }} /></div></div> : loadError ? (
            <div className="page-error"><Alert type="error" showIcon message={tr('无法读取此页面数据')} description={loadError} action={<Button size="small" icon={<ReloadOutlined />} onClick={refresh}>{tr('重试')}</Button>} /></div>
          ) : (
            <>
              {page === 'overview' && <OverviewPage accounts={accounts} groups={groups} providers={providers} policies={policies} onNavigate={setPage} />}
              {page === 'plugins' && <PluginsPage data={plugins} onRefresh={refresh} onError={handleError} />}
              {page === 'access' && <AccessModePage onError={handleError} />}
              {page === 'accounts' && <><AccountsPage data={accounts} onRefresh={refresh} onError={handleError} /><div className="account-memory-section"><h2>{tr('账号共享项目记忆')}</h2><p>{tr('共享项目记忆按平台账号存储，不等同于会话记忆策略。')}</p><ProjectMemoriesPanel data={memories} accounts={accounts} onRefresh={refresh} onError={handleError} /></div></>}
              {page === 'groups' && <GroupsPage groups={groups} accounts={accounts} providers={providers} policies={policies} tools={tools} libraries={libraries} onRefresh={refresh} onError={handleError} />}
              {page === 'conversations' && <section className="conversation-workspace"><Tabs activeKey={view} onChange={(key) => go(`/admin/conversations/${key}`)} items={[
                { key: 'status', label: tr('运行状态'), children: view === 'status' && <ChatbotRuntimePage groups={groups} accounts={accounts} onError={handleError} onNavigate={setPage} onRefresh={refresh} view="status" /> },
                { key: 'approvals', label: tr('操作审批'), children: view === 'approvals' && <ChatbotRuntimePage groups={groups} accounts={accounts} onError={handleError} onNavigate={setPage} onRefresh={refresh} view="approvals" /> },
                { key: 'logs', label: tr('聊天记录'), children: <LogsPage data={logs} total={logsTotal} enabled={logsEnabled} plugins={plugins} accounts={accounts} groups={groups} page={logPage} pageSize={logPageSize} onPage={setLogPage} onPageSize={(value) => { setLogPage(1); setLogPageSize(value); }} form={filterForm} onFilter={(values) => { setLogPage(1); setLogFilters(values); }} onCleared={() => { setLogPage(1); refresh(); }} /> },
                { key: 'statistics', label: tr('统计'), children: view === 'statistics' && <ConversationStatistics groups={groups} accounts={accounts} /> },
                { key: 'memories', label: tr('会话记忆'), children: view === 'memories' && <ConversationMemories groups={groups} accounts={accounts} /> },
              ]} /></section>}
              {page === 'providers' && <ProvidersPanel data={providers} onRefresh={refresh} onError={handleError} />}
              {page === 'prices' && <PricesPanel data={prices} onRefresh={refresh} onError={handleError} />}
              {page === 'identities' && <PolicyPanel type="identity" data={policies} providers={providers} libraries={libraries} tools={tools} onRefresh={refresh} onError={handleError} />}
              {page === 'dialogs' && <PolicyPanel type="dialog" data={policies} providers={providers} libraries={libraries} onRefresh={refresh} onError={handleError} />}
              {page === 'voices' && <PolicyPanel type="voice" data={policies} providers={providers} libraries={libraries} onRefresh={refresh} onError={handleError} />}
              {(page === 'budgets' || page === 'memory-policies') && <PolicyPanel type={page === 'budgets' ? 'cost' : 'memory'} data={policies} providers={providers} libraries={libraries} onRefresh={refresh} onError={handleError} />}
              {(page === 'skills' || page === 'mcps' || page === 'rules') && <LibraryPanel kind={page} data={libraries[page]} onRefresh={refresh} onError={handleError} />}
              {page === 'tools' && <ToolsPanel data={tools} providers={providers} prices={prices} onRefresh={refresh} onError={handleError} />}
              {page === 'schedules' && <SchedulesPage data={schedules} groups={groups} extensions={extensions} onRefresh={refresh} onError={handleError} />}
              {page === 'commands' && <CommandsPage data={commands} extensions={extensions} onRefresh={refresh} onError={handleError} />}
              {page === 'extensions' && <ExtensionsPanel data={extensions} onRefresh={refresh} onError={handleError} />}
            </>
          )}
          <footer className="content-footer"><span>EDGE CONFIGURATION / NONEBOTMAKER</span><span>SESSION ISOLATED <i /></span></footer>
        </Content>
      </Layout>
    </Layout>
  );
}

function chartNiceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const exponent = Math.floor(Math.log10(value));
  const base = 10 ** exponent;
  const fraction = value / base;
  const step = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return step * base;
}

function chartCompact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(1);
}

function chartDateLabel(date: string, language: 'zh' | 'en'): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleDateString(language === 'en' ? 'en-US' : 'zh-CN', { month: '2-digit', day: '2-digit', timeZone: 'UTC' });
}

type TrendSeriesKey = 'requests' | 'repliesOut' | 'inputTokens' | 'outputTokens' | 'costUsd';
interface TrendSeries { key: TrendSeriesKey; label: string; color: string }

function TrendChart({ title, subtitle, data, series, variant, valueFormat, axisFormat, language }: {
  title: string; subtitle: string; data: ChatbotConversationStatsPoint[]; series: TrendSeries[];
  variant: 'grouped' | 'stacked' | 'line';
  valueFormat: (value: number) => string; axisFormat: (value: number) => string; language: 'zh' | 'en';
}) {
  const [hover, setHover] = useState<number | null>(null);
  const width = 360;
  const height = 172;
  const margin = { top: 14, right: 10, bottom: 26, left: 44 };
  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;
  const slot = data.length ? innerWidth / data.length : innerWidth;
  const stacked = variant === 'stacked';
  const peak = Math.max(0, ...data.map((point) => stacked
    ? series.reduce((sum, entry) => sum + point[entry.key], 0)
    : Math.max(0, ...series.map((entry) => point[entry.key]))));
  const max = chartNiceMax(peak);
  const y = (value: number) => margin.top + innerHeight - value / max * innerHeight;
  const labelStep = Math.max(1, Math.ceil(data.length / 6));
  const labelIndices = new Set<number>();
  for (let index = 0; index < data.length; index += labelStep) labelIndices.add(index);
  const lastIndex = data.length - 1;
  const previousIndex = Math.max(...labelIndices);
  if (lastIndex > previousIndex && lastIndex - previousIndex >= 2) labelIndices.add(lastIndex);
  const active = hover === null ? null : data[hover];
  return <div className="trend-chart" onMouseLeave={() => setHover(null)}>
    <div className="trend-chart-head">
      <div><strong>{title}</strong><span>{subtitle}</span></div>
      <div className="trend-legend">{series.map((entry) => <span key={entry.key}><i style={{ background: entry.color }} />{entry.label}</span>)}</div>
    </div>
    <div className="trend-chart-body">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={title}>
        {[0, 0.5, 1].map((ratio) => {
          const value = max * ratio;
          const lineY = y(value);
          return <g key={ratio}>
            <line x1={margin.left} x2={width - margin.right} y1={lineY} y2={lineY} className="trend-grid-line" />
            <text x={margin.left - 6} y={lineY + 3} textAnchor="end" className="trend-axis-text">{axisFormat(value)}</text>
          </g>;
        })}
        {variant === 'line' ? series.map((entry) => {
          const points = data.map((point, index) => `${index ? 'L' : 'M'}${margin.left + slot * (index + 0.5)} ${y(point[entry.key])}`).join(' ');
          const area = `${points} L${margin.left + slot * (data.length - 0.5)} ${margin.top + innerHeight} L${margin.left + slot * 0.5} ${margin.top + innerHeight} Z`;
          return <g key={entry.key}>
            {data.length > 1 && <path d={area} fill={entry.color} opacity="0.08" />}
            <path d={points} fill="none" stroke={entry.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
            {data.map((point, index) => <circle key={point.date} cx={margin.left + slot * (index + 0.5)} cy={y(point[entry.key])} r={index === hover ? 3.5 : 2.2} fill={entry.color} />)}
          </g>;
        }) : data.map((point, index) => {
          const center = margin.left + slot * (index + 0.5);
          if (stacked) {
            const barWidth = Math.min(22, slot * 0.56);
            let cumulative = 0;
            return <g key={point.date}>{series.map((entry) => {
              const value = point[entry.key];
              if (value <= 0) return null;
              const barHeight = value / max * innerHeight;
              const barY = margin.top + innerHeight - (cumulative + value) / max * innerHeight;
              cumulative += value;
              return <rect key={entry.key} x={center - barWidth / 2} y={barY} width={barWidth} height={Math.max(1, barHeight)} rx="1.5" fill={entry.color} opacity={hover === null || hover === index ? 1 : 0.55} />;
            })}</g>;
          }
          const barWidth = Math.min(11, slot * 0.26);
          return <g key={point.date}>{series.map((entry, seriesIndex) => {
            const value = point[entry.key];
            if (value <= 0) return null;
            const barHeight = value / max * innerHeight;
            const offset = series.length === 1 ? 0 : (seriesIndex - (series.length - 1) / 2) * (barWidth + 2);
            return <rect key={entry.key} x={center + offset - barWidth / 2} y={margin.top + innerHeight - barHeight} width={barWidth} height={Math.max(1, barHeight)} rx="1.5" fill={entry.color} opacity={hover === null || hover === index ? 1 : 0.55} />;
          })}</g>;
        })}
        {data.map((point, index) => {
          return labelIndices.has(index) ? <text key={point.date} x={margin.left + slot * (index + 0.5)} y={height - 8} textAnchor="middle" className="trend-axis-text">{chartDateLabel(point.date, language)}</text> : null;
        })}
        {data.map((point, index) => <rect key={`hit-${point.date}`} x={margin.left + slot * index} y={margin.top} width={slot} height={innerHeight} fill="transparent" onMouseEnter={() => setHover(index)} />)}
      </svg>
      {active && <div className="trend-tooltip" style={{ left: `${Math.min(88, Math.max(12, ((hover! + 0.5) / Math.max(1, data.length)) * 100))}%` }}>
        <strong>{chartDateLabel(active.date, language)} · UTC</strong>
        {series.map((entry) => <div key={entry.key}><span><i style={{ background: entry.color }} />{entry.label}</span><b>{valueFormat(active[entry.key])}</b></div>)}
      </div>}
    </div>
  </div>;
}

function ConversationStatistics({ groups, accounts }: { groups: GroupRecord[]; accounts: BotAccountRecord[] }) {
  const { tr, language } = useI18n();
  const [selectedKey, setSelectedKey] = useState('');
  const [rangeDays, setRangeDays] = useState(14);
  const [stats, setStats] = useState<{ key: string; value: ChatbotConversationStats } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const targets = groups.flatMap((group) => conversationIdList(group.externalId).map((externalId) => ({ group, externalId, key: JSON.stringify([group.id, externalId]) })));
  const target = targets.find((item) => item.key === selectedKey);
  const group = target?.group;
  const externalId = target?.externalId;
  useEffect(() => {
    if (!targets.some((item) => item.key === selectedKey)) setSelectedKey(targets[0]?.key ?? '');
  }, [groups, selectedKey]);
  useEffect(() => {
    if (!group || !externalId) { setStats(null); return; }
    let active = true;
    setLoading(true); setStats(null); setError('');
    api.getChatbotConversationStats(group.accountId, group.id, externalId, rangeDays)
      .then((result) => { if (active) setStats({ key: selectedKey, value: result }); })
      .catch((reason) => { if (active) setError(formatError(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [group?.id, group?.accountId, externalId, selectedKey, refreshKey, rangeDays]);
  const currentStats = stats?.key === selectedKey ? stats.value : null;
  const number = (value: number) => new Intl.NumberFormat(language === 'en' ? 'en-US' : 'zh-CN').format(value);
  return <section className="conversation-statistics">
    <div className="memory-target-row"><Select className="full-width" value={selectedKey || undefined} onChange={setSelectedKey} placeholder={tr('选择会话')} options={targets.map(({ group: item, externalId: id, key }) => ({ value: key, label: `${accounts.find((account) => account.id === item.accountId)?.name ?? item.accountId} · ${item.name || id} · ${id}` }))} /><Segmented size="small" value={rangeDays} onChange={(value) => setRangeDays(Number(value))} options={[{ value: 7, label: tr('7 天') }, { value: 14, label: tr('14 天') }, { value: 30, label: tr('30 天') }]} /><Button icon={<ReloadOutlined />} loading={loading} disabled={!target} onClick={() => setRefreshKey((value) => value + 1)}>{tr('刷新')}</Button></div>
    {!target && <Alert type="info" showIcon message={tr('没有可管理会话，请先绑定群聊或私聊。')} />}
    {loading && <div role="status"><Spin size="small" /> {tr('正在读取会话统计…')}</div>}
    {error && <Alert type="error" showIcon message={tr('会话统计读取失败')} description={error} />}
    {currentStats?.enabled === false && <Alert type="info" showIcon message={tr('对话日志已关闭，当前无法提供会话统计。')} description={tr('服务端 LOG_RECORD 未开启；请勿将未记录的费用视为零。')} />}
    {currentStats?.enabled && <>
      <Alert type={currentStats.truncated ? 'warning' : 'info'} showIcon message={currentStats.truncated ? tr('部分统计：存在更早的日志未扫描') : tr('基于当前保留日志的会话统计')} description={`${tr('按账号与群绑定扫描最近最多 1000 条原始日志，仅计入当前所选 OpenID；实际范围受日志保留影响，不代表全量账单。')} ${tr('已扫描原始记录')}：${number(currentStats.scanned)}`} />
      <div className="runtime-status-grid">
        <div><span>{tr('收到消息')}</span><strong>{number(currentStats.messagesIn)}</strong></div>
        <div><span>{tr('发出回复')}</span><strong>{number(currentStats.repliesOut)}</strong></div>
        <div><span>{tr('错误记录')}</span><strong>{number(currentStats.errors)}</strong></div>
        <div><span>{tr('日志内费用（USD）')}</span><strong>${currentStats.costUsd < 0.01 ? currentStats.costUsd.toFixed(6) : currentStats.costUsd.toFixed(4)}</strong></div>
        <div><span>{tr('计费记录数')}</span><strong>{number(currentStats.charges)}</strong></div>
      </div>
      <div className="stats-trend-heading">
        <div><strong>{tr('时间趋势')}</strong><span>{tr('按 UTC 日期聚合，仅统计当前会话 OpenID')}</span></div>
        <small>{tr('最近')} {currentStats.days} {tr('天')}</small>
      </div>
      <div className="stats-trend-grid">
        <TrendChart title={tr('请求 / 回复')} subtitle={tr('模型请求与已发送回复')} data={currentStats.series ?? []}
          series={[{ key: 'requests', label: tr('请求'), color: 'var(--accent)' }, { key: 'repliesOut', label: tr('回复'), color: 'var(--muted-strong)' }]}
          variant="grouped" valueFormat={number} axisFormat={chartCompact} language={language} />
        <TrendChart title={tr('Token')} subtitle={tr('输入与输出 token')} data={currentStats.series ?? []}
          series={[{ key: 'inputTokens', label: tr('输入'), color: 'var(--accent)' }, { key: 'outputTokens', label: tr('输出'), color: 'var(--warn)' }]}
          variant="stacked" valueFormat={number} axisFormat={chartCompact} language={language} />
        <TrendChart title={tr('成本')} subtitle="USD" data={currentStats.series ?? []}
          series={[{ key: 'costUsd', label: tr('成本'), color: 'var(--warn)' }]}
          variant="line" valueFormat={(value) => `$${value.toFixed(4)}`} axisFormat={(value) => value >= 0.01 ? `$${value.toFixed(2)}` : `$${value.toFixed(4)}`} language={language} />
      </div>
    </>}
  </section>;
}

function ConversationMemories({ groups, accounts }: { groups: GroupRecord[]; accounts: BotAccountRecord[] }) {
  const { tr, language } = useI18n();
  const { message } = AntApp.useApp();
  const drawer = useDrawer();
  const [form] = Form.useForm<ConversationMemoryInput>();
  const [selectedKey, setSelectedKey] = useState('');
  const [items, setItems] = useState<ConversationMemoryItem[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const targets = groups.flatMap((group) => conversationIdList(group.externalId).map((externalId) => ({ group, externalId, key: JSON.stringify([group.id, externalId]) })));
  const target = targets.find((item) => item.key === selectedKey);
  const group = target?.group;
  const externalId = target?.externalId;
  useEffect(() => {
    if (!targets.some((item) => item.key === selectedKey)) setSelectedKey(targets[0]?.key ?? '');
  }, [groups, selectedKey]);
  useEffect(() => {
    if (!group || !externalId) { setItems([]); return; }
    let active = true;
    setLoading(true); setError('');
    api.listConversationMemories(group.accountId, group.id, externalId).then((data) => { if (active) setItems(data); })
      .catch((reason) => { if (active) { setItems([]); setError(formatError(reason)); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [group?.id, group?.accountId, externalId, refreshKey]);
  const editing = items.find((item) => item.id === drawer.editingId);
  useEffect(() => {
    if (!drawer.open) return;
    form.resetFields();
    form.setFieldsValue({ name: editing?.name ?? '', title: editing?.title ?? '', description: editing?.description ?? '', content: editing?.content ?? '', type: editing?.type ?? 'reference', status: editing?.status ?? 'confirmed' });
  }, [drawer.open, editing, form]);
  const save = async (values: ConversationMemoryInput) => {
    if (!group || !externalId) return;
    setBusy(true);
    try {
      await api.saveConversationMemory(group.accountId, group.id, externalId, values, editing?.name);
      drawer.close(); setRefreshKey((value) => value + 1); message.success(tr('保存成功'));
    } catch (reason) { setError(formatError(reason)); }
    finally { setBusy(false); }
  };
  const act = async (action: 'approve' | 'delete', item: ConversationMemoryItem) => {
    if (!group || !externalId) return;
    setBusy(true);
    try {
      if (action === 'approve') await api.approveConversationMemory(group.accountId, group.id, externalId, item.name);
      else await api.deleteConversationMemory(group.accountId, group.id, externalId, item.name);
      setRefreshKey((value) => value + 1);
    } catch (reason) { setError(formatError(reason)); }
    finally { setBusy(false); }
  };
  const columns: TableColumnsType<ConversationMemoryItem> = [
    { title: tr('标题'), dataIndex: 'title', key: 'title', ellipsis: true },
    { title: tr('记忆名称'), dataIndex: 'name', key: 'name', ellipsis: true },
    { title: tr('说明'), dataIndex: 'description', key: 'description', ellipsis: true, render: (value: string) => value || '—' },
    { title: tr('类型'), dataIndex: 'type', key: 'type', render: (type: MemoryType) => tr(({ user: '用户偏好', feedback: '反馈', project: '项目', reference: '参考资料' } as Record<MemoryType, string>)[type]) },
    { title: tr('状态'), dataIndex: 'status', key: 'status', render: (status: string) => <Tag color={status === 'pending' ? 'warning' : 'success'}>{tr(status === 'pending' ? '待审核' : '已确认')}</Tag> },
    { title: tr('到期时间'), dataIndex: 'expiresAt', key: 'expiresAt', render: (value: number) => prettyDate(value, language) },
    { title: tr('操作'), key: 'action', render: (_, item) => <Space wrap><Button size="small" disabled={busy} onClick={() => drawer.edit(item.id)}>{tr('编辑')}</Button>{item.status === 'pending' && <Popconfirm title={tr('确认此条会话记忆并允许进入模型上下文？')} onConfirm={() => void act('approve', item)}><Button size="small" disabled={busy}>{tr('确认记忆')}</Button></Popconfirm>}<Popconfirm title={tr('确定永久删除此条会话记忆？')} okText={tr('删除')} okButtonProps={{ danger: true }} onConfirm={() => void act('delete', item)}><Button size="small" danger disabled={busy}>{tr('删除')}</Button></Popconfirm></Space> },
  ];
  return <section className="conversation-memories">
    <div className="memory-target-row"><Select className="full-width" value={selectedKey || undefined} onChange={(key) => { drawer.close(); setSelectedKey(key); }} placeholder={tr('选择会话')} options={targets.map(({ group: item, externalId: id, key }) => ({ value: key, label: `${accounts.find((account) => account.id === item.accountId)?.name ?? item.accountId} · ${item.name || id} · ${id}` }))} /><Button onClick={() => setRefreshKey((value) => value + 1)} icon={<ReloadOutlined />}>{tr('刷新')}</Button></div>
    {!target && <Alert type="info" showIcon message={tr('没有可管理会话，请先绑定群聊或私聊。')} />}
    {group && !group.memoryPolicyId && <Alert type="info" showIcon message={tr('此会话未选择记忆策略；请在群聊管理选择后再管理条目。')} />}
    {error && <Alert type="warning" showIcon message={tr('会话记忆读取或操作失败')} description={error} />}
    {group && <><div className="memory-list-toolbar"><span>{tr('会话记忆')} · {items.length}</span><Button type="primary" icon={<PlusOutlined />} disabled={!group.memoryPolicyId || loading || Boolean(error)} onClick={() => drawer.edit()}>{tr('新增会话记忆')}</Button></div>
      <Table rowKey="id" loading={loading} columns={columns} dataSource={items} pagination={{ pageSize: 10 }} scroll={{ x: 850 }} className="data-table" locale={{ emptyText: tr('当前会话没有记忆条目') }} expandable={{ expandedRowRender: (item) => <div className="log-details"><p>{tr('记忆内容')}</p><DetailValue value={item.content} /></div> }} />
      <Drawer title={<DrawerTitle label="CONVERSATION MEMORY" title={editing ? tr('编辑会话记忆') : tr('新增会话记忆')} />} open={drawer.open} onClose={drawer.close} destroyOnClose footer={<div className="drawer-footer"><Button onClick={drawer.close}>{tr('取消')}</Button><Button type="primary" loading={busy} onClick={() => form.submit()}>{tr('保存')}</Button></div>}>
        <Form form={form} layout="vertical" onFinish={save}>
          <Form.Item name="name" label={tr('记忆名称')} extra={tr('1–64 位小写英文、数字、下划线或连字符，首位必须是字母或数字。')} rules={[{ required: true }, { pattern: /^[a-z0-9][a-z0-9_-]{0,63}$/, message: tr('记忆名称格式无效') }]}><Input maxLength={64} disabled={Boolean(editing)} /></Form.Item>
          <Form.Item name="title" label={tr('标题')} rules={[{ required: true }, { max: 120 }, { pattern: /^[^\r\n]*$/, message: tr('标题不能换行') }]}><Input maxLength={120} /></Form.Item>
          <Form.Item name="description" label={tr('说明')} rules={[{ max: 500 }, { pattern: /^[^\r\n]*$/, message: tr('说明不能换行') }]}><Input maxLength={500} showCount /></Form.Item>
          <Form.Item name="type" label={tr('类型')}><Select options={(['user', 'feedback', 'project', 'reference'] as MemoryType[]).map((value) => ({ value, label: tr(({ user: '用户偏好', feedback: '反馈', project: '项目', reference: '参考资料' } as Record<MemoryType, string>)[value]) }))} /></Form.Item>
          <Form.Item name="status" label={tr('状态')}><Select options={[{ value: 'pending', label: tr('待审核') }, { value: 'confirmed', label: tr('已确认') }]} /></Form.Item>
          <Form.Item name="content" label={tr('记忆内容')} rules={[{ required: true }, { max: 20000 }]}><Input.TextArea rows={8} showCount maxLength={20000} /></Form.Item>
        </Form>
      </Drawer>
    </>}
  </section>;
}

function ToolsPanel({ data, providers, prices, onRefresh, onError }: { data: LibraryRecord[]; providers: ProviderRecord[]; prices: ModelPriceRecord[]; onRefresh: () => void; onError: (error: unknown) => void }) {
  const { tr } = useI18n();
  const drawer = useDrawer();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const editing = data.find((item) => item.id === drawer.editingId);
  const kind = Form.useWatch(['config', 'kind'], { form, preserve: true }) as string | undefined;
  const providerId = Form.useWatch(['config', 'providerId'], { form, preserve: true }) as string | undefined;
  const imageModel = Form.useWatch(['config', 'model'], { form, preserve: true }) as string | undefined;
  const builtinName = editing?.config.kind === 'builtin' ? String(editing.config.name ?? '') : 'chat_generate_image';
  const currentKind = kind ?? (editing?.config.kind as string | undefined);
  const isImageTool = currentKind === 'builtin' && builtinName === 'chat_generate_image';
  const isVideoTool = currentKind === 'builtin' && builtinName === 'chat_generate_video';
  const isSearchTool = currentKind === 'builtin' && builtinName === 'WebSearch';
  const searchEngine = (Form.useWatch(['config', 'engine'], { form, preserve: true }) as string | undefined) ?? 'auto';
  const supportsExtendedImageQuality = /^gpt-image-2\.5-(?:flare|sunburst)(?:-\d{4}-\d{2}-\d{2})?$/.test(imageModel ?? '');
  useEffect(() => {
    if (!drawer.open) return;
    form.resetFields();
    form.setFieldsValue({ name: editing?.name ?? '', description: editing?.description ?? '', enabled: editing?.enabled ?? false,
      config: { kind: 'https', name: '', method: 'POST', readOnly: false, url: '', providerId: '', model: '', size: '1024x1024', quality: 'low', fallbackCostPerImage: 0,
        protocol: 'minimax', resolution: '768P', duration: 6, fallbackCostPerSecond: 0,
        engine: 'auto', baseUrl: '', cx: '', limit: 5, apiKey: '',
        ...editing?.config, authToken: '', parameterSchemaText: JSON.stringify(editing?.config.parameterSchema ?? {}, null, 2) },
    });
  }, [drawer.open, editing, form]);
  const save = async (values: { name: string; description?: string; enabled: boolean; config: JsonObject }) => {
    let schema: unknown = editing?.config.parameterSchema ?? {};
    if (values.config.kind === 'https') {
      try { schema = JSON.parse(String(values.config.parameterSchemaText || '{}')); }
      catch { onError(new Error(tr('参数 Schema 必须是有效 JSON'))); return; }
      if (!schema || typeof schema !== 'object' || Array.isArray(schema)) { onError(new Error(tr('参数 Schema 必须是 JSON 对象'))); return; }
    }
    const { parameterSchemaText: _, ...config } = values.config;
    if (!config.authToken) delete config.authToken;
    if (!config.apiKey) delete config.apiKey;
    if (config.kind === 'builtin') config.name = builtinName;
    if (isImageTool && values.enabled && (!config.providerId || !config.model || !Number(config.fallbackCostPerImage))) {
      onError(new Error(tr('启用生图工具前必须选供应商、模型并设置每张兜底价'))); return;
    }
    if (isVideoTool && values.enabled && (!config.providerId || !config.model || !Number(config.fallbackCostPerSecond))) {
      onError(new Error(tr('启用视频工具前必须选供应商、模型并设置每秒兜底价'))); return;
    }
    setSaving(true);
    try {
      await api.saveTool({ name: values.name, description: values.description ?? '', enabled: values.enabled, config: { ...config, parameterSchema: schema } }, editing?.id);
      drawer.close(); onRefresh();
    } catch (reason) { onError(reason); }
    finally { setSaving(false); }
  };
  const columns: TableColumnsType<LibraryRecord> = [
    { title: tr('名称'), dataIndex: 'name', key: 'name' },
    { title: tr('类型'), key: 'kind', render: (_, item) => item.config.kind === 'builtin' ? item.config.name === 'chat_generate_image' ? tr('内置生图') : item.config.name === 'chat_generate_video' ? tr('内置视频') : item.config.name === 'WebSearch' ? tr('联网搜索') : tr('内置工具') : tr('自定义 HTTPS JSON API') },
    { title: tr('接口地址 / 模型'), key: 'target', render: (_, item) => <span className="table-mono">{String(item.config.kind === 'builtin' ? item.config.name === 'chat_generate_image' || item.config.name === 'chat_generate_video' ? item.config.model || tr('未配置') : item.config.name === 'WebSearch' ? `${tr('引擎')}：${String(item.config.engine ?? 'auto')}` : item.config.name ?? '—' : item.config.url ?? '—')}</span> },
    { title: tr('状态'), dataIndex: 'enabled', key: 'enabled', render: (enabled: boolean) => <StatusTag enabled={enabled} /> },
    { title: tr('操作'), key: 'actions', render: (_, item) => <Space><Button size="small" onClick={() => drawer.edit(item.id)}>{tr('编辑')}</Button>{item.config.kind !== 'builtin' && <Popconfirm title={`${tr('删除')}“${item.name}”？`} onConfirm={() => void api.deleteTool(item.id).then(onRefresh).catch(onError)}><Button danger size="small">{tr('删除')}</Button></Popconfirm>}</Space> },
  ];
  return <section className="data-page"><PageToolbar count={data.length} noun="TOOLS" action={tr('新增工具')} onCreate={() => drawer.edit()} />
    <Alert type="info" showIcon message={tr('工具先在目录配置，再在身份策略授权；群聊只能收紧审批或禁用。')} />
    {data.length ? <Table rowKey="id" className="data-table" dataSource={data} columns={columns} pagination={{ pageSize: 10 }} scroll={{ x: 760 }} /> : <EmptyTable title={tr('还没有工具')} description={tr('预置生图工具默认关闭；添加工具后仍需在身份策略授权。')} onCreate={() => drawer.edit()} />}
    <Drawer width={640} title={<DrawerTitle label="TOOL CATALOG" title={editing ? tr('编辑工具') : tr('新增工具')} />} open={drawer.open} onClose={drawer.close} destroyOnClose footer={<div className="drawer-footer"><Button onClick={drawer.close}>{tr('取消')}</Button><Button type="primary" loading={saving} onClick={() => form.submit()}>{tr('保存工具')}</Button></div>}>
      <Form form={form} layout="vertical" onFinish={save}>
        <Form.Item name="name" label={tr('名称')} rules={[{ required: true, message: tr('请输入名称') }]}><Input /></Form.Item>
        <Form.Item name="description" label={tr('说明')}><Input.TextArea rows={2} /></Form.Item>
        <Form.Item name={['config', 'kind']} label={tr('工具类型')}><Select disabled={Boolean(editing)} options={[{ value: 'https', label: tr('自定义 HTTPS JSON API') }, { value: 'builtin', label: tr('内置工具（生图 / 视频 / 搜索）') }]} /></Form.Item>
        {kind === 'https' ? <>
          <Form.Item name={['config', 'name']} label={tr('工具函数名')} rules={[{ required: true, pattern: /^[a-zA-Z][a-zA-Z0-9_]*$/, message: tr('函数名只能使用英文、数字与下划线') }]}><Input placeholder="my_tool" /></Form.Item>
          <Form.Item name={['config', 'url']} label="HTTPS URL" rules={[{ required: true }, { type: 'url' }, { pattern: /^https:\/\//i, message: tr('只允许 HTTPS 地址') }]}><Input placeholder="https://api.example.com/tools" /></Form.Item>
          <div className="form-grid two-cols"><Form.Item name={['config', 'method']} label="HTTP Method"><Select onChange={(method: string) => form.setFieldValue(['config', 'readOnly'], method === 'GET')} options={[{ value: 'POST', label: 'POST' }, { value: 'GET', label: 'GET' }]} /></Form.Item>
          <Form.Item name={['config', 'readOnly']} label={tr('只读工具')} valuePropName="checked"><Switch disabled /></Form.Item></div>
          <Form.Item name={['config', 'authToken']} label={tr('访问令牌')} extra={tr('留空保留已存令牌；保存后不会显示明文。')}><Input.Password autoComplete="new-password" /></Form.Item>
          <Form.Item name={['config', 'parameterSchemaText']} label={tr('参数 Schema JSON')}><Input.TextArea rows={5} spellCheck={false} /></Form.Item>
          <Alert type="warning" showIcon message={tr('目标 URL 的内网地址、重定向和非 JSON 响应由服务端拒绝；请勿将密钥写在 URL 中。')} />
        </> : isImageTool ? <>
          <Alert type="info" showIcon message={tr('生图工具默认关闭，启用前必须配置真实供应商、图像模型与每张兜底价。')} />
          <Form.Item name={['config', 'providerId']} label={tr('AI 供应商')} rules={[{ required: true, message: tr('请选择AI供应商') }]}><Select options={enabledProviders(providers, 'text').map((item) => ({ value: item.id, label: item.name }))} /></Form.Item>
          <Form.Item name={['config', 'model']} label={tr('图像模型')} rules={[{ required: true, message: tr('请选择模型') }]}><Select showSearch onChange={(model: string) => { if (!/^gpt-image-2\.5-(?:flare|sunburst)(?:-\d{4}-\d{2}-\d{2})?$/.test(model) && ['xhigh', 'max'].includes(String(form.getFieldValue(['config', 'quality'])))) form.setFieldValue(['config', 'quality'], 'low'); }} options={prices.filter((item) => item.enabled && (providers.find((provider) => provider.id === providerId)?.models.includes(item.model) ?? true)).map((item) => ({ value: item.model, label: item.model }))} /></Form.Item>
          <div className="form-grid two-cols"><Form.Item name={['config', 'size']} label={tr('尺寸')}><Select options={['1024x1024', '1536x1024', '1024x1536'].map((value) => ({ value, label: value }))} /></Form.Item><Form.Item name={['config', 'quality']} label={tr('质量')}><Select options={['low', 'medium', 'high', ...(supportsExtendedImageQuality ? ['xhigh', 'max'] : [])].map((value) => ({ value, label: value }))} /></Form.Item></div>
          <Form.Item name={['config', 'fallbackCostPerImage']} label={tr('每张兜底价（USD）')} extra={tr('接口不返回可计费用量时按此价计费；启用前必须大于 0。')}><InputNumber min={0} precision={4} addonBefore="$" className="full-width" /></Form.Item>
        </> : isVideoTool ? <>
          <Alert type="info" showIcon message={tr('视频工具默认关闭，启用前必须配置真实供应商、视频模型与每秒兜底价。')} description={tr('MiniMax 使用官方异步任务接口；MiniMax V2 使用 /v2/video_generation；OpenAI 兼容接口使用 /videos 任务与内容下载。QQ 富媒体单文件上限 5 MB，其他平台受各自接口限制。')} />
          <Form.Item name={['config', 'providerId']} label={tr('AI 供应商')} rules={[{ required: true, message: tr('请选择AI供应商') }]}><Select options={enabledProviders(providers, 'video').map((item) => ({ value: item.id, label: item.name }))} onChange={(id: string) => { const selected = providers.find((item) => item.id === id); form.setFieldValue(['config', 'model'], selected?.defaultModel || selected?.models[0] || ''); }} /></Form.Item>
          <Form.Item name={['config', 'model']} label={tr('视频模型')} rules={[{ required: true, message: tr('请选择模型') }]}><Select showSearch options={(providers.find((item) => item.id === providerId)?.models ?? []).map((model) => ({ value: model, label: model }))} /></Form.Item>
          <div className="form-grid two-cols">
            <Form.Item name={['config', 'protocol']} label={tr('接口协议')}><Select options={[{ value: 'minimax', label: tr('MiniMax 官方异步任务') }, { value: 'minimax-v2', label: tr('MiniMax V2 /v2/video_generation') }, { value: 'openai', label: tr('OpenAI 兼容 /videos') }, { value: 'veo', label: tr('Google Veo 长任务') }]} /></Form.Item>
            <Form.Item name={['config', 'resolution']} label={tr('默认分辨率')}><Select options={[{ value: '768P', label: '768P' }, { value: '1080P', label: '1080P / 2K' }]} /></Form.Item>
          </div>
          <div className="form-grid two-cols">
            <Form.Item name={['config', 'duration']} label={tr('默认时长（秒）')}><InputNumber min={1} max={30} precision={0} className="full-width" /></Form.Item>
            <Form.Item name={['config', 'fallbackCostPerSecond']} label={tr('每秒兜底价（USD）')} extra={tr('未配置每秒单价时按此价计费；启用前必须大于 0。')}><InputNumber min={0} precision={4} addonBefore="$" addonAfter="/s" className="full-width" /></Form.Item>
          </div>
        </> : isSearchTool ? <>
          <Alert type="info" showIcon message={tr('搜索配置保存在这个工具上，不再依赖插件设置。免费引擎不需要 Key；Tavily / Serper / Brave / Google / Bing / SearXNG 可填对应 API 地址和 Key。')} />
          <div className="form-grid two-cols">
            <Form.Item name={['config', 'engine']} label={tr('搜索引擎')}><Select options={SEARCH_ENGINE_OPTIONS} onChange={(value: string) => {
              if (!['brave', 'tavily', 'serper', 'google', 'bing', 'searxng'].includes(value)) form.setFieldValue(['config', 'apiKey'], '');
            }} /></Form.Item>
            <Form.Item name={['config', 'limit']} label={tr('结果数量')}><InputNumber min={1} max={10} precision={0} className="full-width" /></Form.Item>
          </div>
          {['brave', 'tavily', 'serper', 'google', 'bing', 'searxng'].includes(searchEngine) && <Form.Item name={['config', 'apiKey']} label={tr('API Key')} extra={tr('留空保留已保存的 Key；Key 会加密存储且不再显示明文。')}><Input.Password autoComplete="new-password" placeholder={searchEngine === 'bing' ? tr('可选；留空使用免费 Bing') : searchEngine === 'searxng' ? tr('可选；实例未开启鉴权时留空') : tr('填写对应引擎的 API Key')} /></Form.Item>}
          {searchEngine === 'google' && <Form.Item name={['config', 'cx']} label={tr('Google 搜索引擎 ID（CX）')} rules={[{ required: true, message: tr('请输入 CX') }]}><Input placeholder="0123456789:abcdef" /></Form.Item>}
          {['tavily', 'serper', 'searxng'].includes(searchEngine) && <Form.Item name={['config', 'baseUrl']} label={tr('API 地址')}
            extra={searchEngine === 'searxng' ? tr('SearXNG 实例地址，必须支持 /search?format=json。') : tr('可选，留空使用官方默认地址。')}
            rules={searchEngine === 'searxng' ? [{ required: true, message: tr('请输入 SearXNG 地址') }, { type: 'url' }, { pattern: /^https:\/\//i, message: tr('只允许 HTTPS 地址') }] : [{ type: 'url' }, { pattern: /^https:\/\//i, message: tr('只允许 HTTPS 地址') }]}>
            <Input placeholder={searchEngine === 'tavily' ? 'https://api.tavily.com/search' : searchEngine === 'serper' ? 'https://google.serper.dev/search' : 'https://search.example.com'} />
          </Form.Item>}
          <Alert type="warning" showIcon message={tr('自动模式只使用免费引擎，结果可能不稳定；新闻类查询建议配置 Tavily、Serper 或 Brave 等带 Key 的搜索 API。')} />
        </> : <Alert type="info" showIcon message={`${tr('内置工具函数')}：${builtinName}`} description={tr('此函数名不可改动；只在身份策略授权后才可用于聊天。')} />}
        <Form.Item name="enabled" label={tr('启用状态')} valuePropName="checked"><Switch /></Form.Item>
      </Form>
    </Drawer>
  </section>;
}

function AccessModePage({ onError }: { onError: (reason: unknown) => void }) {
  const { tr } = useI18n();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [method, setMethod] = useState<'webhook' | 'websocket'>('webhook');
  const [envMethod, setEnvMethod] = useState<'webhook' | 'websocket'>('webhook');
  const [source, setSource] = useState<'setting' | 'env'>('env');
  const [transport, setTransport] = useState<'do' | 'queue' | 'cron'>('do');
  const [transportSource, setTransportSource] = useState<'setting' | 'default'>('default');
  const [queueAvailable, setQueueAvailable] = useState(false);
  const [transportSaving, setTransportSaving] = useState(false);
  const [statusPage, setStatusPage] = useState(false);
  const [statusSaving, setStatusSaving] = useState(false);

  useEffect(() => {
    let active = true;
    api.getRuntimeSettings()
      .then((value) => {
        if (!active) return;
        setMethod(value.apiMethod);
        setEnvMethod(value.envMethod);
        setSource(value.source);
        setTransport(value.messageTransport);
        setTransportSource(value.messageTransportSource);
        setQueueAvailable(value.queueAvailable);
        setStatusPage(value.statusPage);
      })
      .catch(onError)
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [onError]);

  const save = async (next: 'webhook' | 'websocket') => {
    if (next === method) return;
    setSaving(true);
    try {
      await api.saveRuntimeSettings(next);
      setMethod(next);
      setSource('setting');
    } catch (reason) {
      onError(reason);
    } finally {
      setSaving(false);
    }
  };

  const saveTransport = async (next: 'do' | 'queue' | 'cron') => {
    if (next === transport) return;
    setTransportSaving(true);
    try {
      setTransport(await api.saveMessageTransport(next));
      setTransportSource('setting');
    } catch (reason) {
      onError(reason);
    } finally {
      setTransportSaving(false);
    }
  };

  const toggleStatusPage = async (next: boolean) => {
    setStatusSaving(true);
    try {
      setStatusPage(await api.saveStatusPage(next));
    } catch (reason) {
      onError(reason);
    } finally {
      setStatusSaving(false);
    }
  };
  const statusUrl = `${window.location.origin}/#/status`;

  return (
    <Space direction="vertical" size={18} style={{ width: '100%' }}>
    <Card className="data-card">
      {loading ? <Skeleton active /> : (
        <Space direction="vertical" size={18} style={{ width: '100%' }}>
          <Segmented
            value={method}
            disabled={saving}
            onChange={(value) => void save(value as 'webhook' | 'websocket')}
            options={[{ label: tr('Webhook（推荐）'), value: 'webhook' }, { label: tr('WebSocket'), value: 'websocket' }]}
          />
          <Alert
            type="warning"
            showIcon
            message={tr('切换后必须同步修改 QQ 开放平台的事件订阅方式，否则收不到消息。')}
            description={tr('Webhook：QQ 主动回调，Durable Object 只在收消息时短暂唤醒，几乎不产生时长计费。WebSocket：保持 3 条长连接，约 336,000 GB-s/月，需要把 DO 消费上限设在 350K 以上。')}
          />
          <Typography.Text type="secondary">
            {source === 'setting' ? tr('当前使用设置页保存的值，已覆盖部署变量。') : `${tr('当前使用部署变量 API_METHOD：')}${envMethod}`}
          </Typography.Text>
        </Space>
      )}
    </Card>
    <Card className="data-card" title={tr('消息处理通道')}>
      {loading ? <Skeleton active paragraph={{ rows: 2 }} /> : (
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <Segmented
            value={transport}
            disabled={transportSaving}
            onChange={(value) => void saveTransport(value as 'do' | 'queue' | 'cron')}
            options={[
              { label: tr('Durable Object（默认）'), value: 'do' },
              { label: tr('Cloudflare Queues'), value: 'queue' },
              { label: tr('D1 + Cron（保底）'), value: 'cron' },
            ]}
          />
          <Alert
            type={transport === 'queue' && !queueAvailable ? 'warning' : 'info'}
            showIcon
            message={transport === 'queue' && !queueAvailable
              ? tr('Queues 绑定未部署，选择 Queue 后会自动回退到 D1 + Cron。')
              : tr('只影响 QQ 的 Webhook 消息；普通回复、唱歌、新闻和视频任务共用同一通道。')}
            description={transport === 'do'
              ? tr('默认使用 Durable Object，消息即时处理；DO 被消费上限阻断时自动降级到 Queues，再不行才落到 D1 + Cron。')
              : transport === 'queue'
                ? tr('队列消费者有 15 分钟执行时间，长任务不占 QQ 回调；视频轮询使用延迟队列消息。')
                : tr('Webhook 只写 D1 任务表并立即 ACK，Cron 每分钟处理一次；最稳定但回复最多延迟约 1 分钟。')}
          />
          <Typography.Text type="secondary">
            {transportSource === 'setting'
              ? tr('当前使用设置页保存的通道。')
              : tr('当前使用默认通道：Durable Object。')}
            {' '}
            {queueAvailable ? tr('Queue 绑定已就绪。') : tr('Queue 绑定未就绪。')}
          </Typography.Text>
        </Space>
      )}
    </Card>
    <Card className="data-card status-page-card" title={tr('公开监控面板')}>
      {loading ? <Skeleton active paragraph={{ rows: 2 }} /> : <div className="inline-setting">
        <div className="inline-setting-copy">
          <strong>{tr('允许未登录访问运行状态')}</strong>
          <small>{tr('只显示服务状态、数量统计和近 24 小时消息量，不显示账号名、群号、模型地址、密钥、聊天内容和费用。')}</small>
          {statusPage && <a className="status-page-link" href="#/status" target="_blank" rel="noreferrer">{statusUrl} <ArrowUpOutlined /></a>}
        </div>
        <Switch checked={statusPage} loading={statusSaving} onChange={(value) => void toggleStatusPage(value)} aria-label={tr('公开监控面板')} />
      </div>}
    </Card>
    </Space>
  );
}

function OverviewPage({ accounts, groups, providers, policies, onNavigate }: {
  accounts: BotAccountRecord[]; groups: GroupRecord[]; providers: ProviderRecord[]; policies: PolicyRecord[]; onNavigate: (page: string) => void;
}) {
  const { tr } = useI18n();
  const activeAccounts = accounts.filter((item) => item.enabled).length;
  const activeGroups = groups.filter((item) => item.enabled).length;
  const activePlatforms = new Set(accounts.filter((item) => item.enabled).map((item) => item.protocol)).size;
  const steps = [
    { index: '01', title: tr('配置 AI 供应商'), detail: tr('填写兼容 API 地址、密钥和模型；常用单价可一键导入。'), done: providers.some((item) => item.enabled), page: 'providers' },
    { index: '02', title: tr('创建身份策略'), detail: tr('选择模型、写人设与基础规则，在身份中授权 Skills/MCP/Rules。'), done: policies.some((item) => item.type === 'identity' && item.enabled), page: 'identities' },
    { index: '03', title: tr('添加平台账号'), detail: tr('选择平台协议并填写凭据；通用运行时由系统自动关联。'), done: accounts.length > 0, page: 'accounts' },
    { index: '04', title: tr('绑定群聊策略'), detail: tr('填写群 openid，选择身份策略和限额。'), done: groups.length > 0, page: 'groups' },
    { index: '05', title: tr('验证会话与日志'), detail: tr('在群里 @ 机器人，检查连接状态和对话日志。'), done: false, page: 'conversations' },
  ];
  return (
    <div className="overview-page">
      <section className="overview-banner">
        <div><span className="banner-label"><span className="online-dot" /> CONFIGURATION PLANE / ONLINE</span><h2>{tr('快速开始')}</h2><p>{tr('依次配置 AI 供应商、身份策略、平台账号和群聊。')}</p></div>
        <div className="banner-code"><span>ENVIRONMENT</span><strong>EDGE / SERVERLESS</strong><span>CONFIG ORDER</span><strong>AI → ACCOUNT → GROUP</strong></div>
      </section>
      <div className="metric-grid">
        <MetricTile index="01" label={tr('接入平台')} value={activePlatforms} total={chatProtocols(CHATBOT_PLUGIN_TYPE).length} icon={<CloudServerOutlined />} onClick={() => onNavigate('accounts')} />
        <MetricTile index="02" label={tr('运行账号')} value={activeAccounts} total={accounts.length} icon={<RobotOutlined />} onClick={() => onNavigate('accounts')} />
        <MetricTile index="03" label={tr('启用群聊')} value={activeGroups} total={groups.length} icon={<TeamOutlined />} onClick={() => onNavigate('groups')} />
        <MetricTile index="04" label={tr('AI供应商')} value={providers.filter((item) => item.enabled).length} total={providers.length} icon={<ApiOutlined />} onClick={() => onNavigate('providers')} />
      </div>
      <div className="overview-status-links">
        <button type="button" onClick={() => onNavigate('conversations')}><MessageOutlined /><strong>{tr('连接与待审批')}</strong><small>{tr('到会话管理查看实时状态')}</small><ArrowRightOutlined /></button>
        <button type="button" onClick={() => onNavigate('budgets')}><DatabaseOutlined /><strong>{tr('费用策略覆盖')}</strong><small>{groups.filter((item) => item.costPolicyId).length} / {groups.length} {tr('个绑定已选费用策略；实际花费见聊天记录')}</small><ArrowRightOutlined /></button>
        <button type="button" onClick={() => go('/admin/conversations/logs')}><ExclamationCircleOutlined /><strong>{tr('异常与成本')}</strong><small>{tr('到聊天记录筛查错误与费用明细')}</small><ArrowRightOutlined /></button>
      </div>
      <Card className="section-card setup-guide" title={<SectionTitle index="00" title={tr('从零配置')} subtitle="SETUP ORDER" />}>
        <div className="setup-steps">{steps.map((step) => <button type="button" key={step.index} className={`setup-step${step.done ? ' is-done' : ''}`} onClick={() => onNavigate(step.page)}>
          <span className="setup-step-index">{step.done ? <CheckCircleOutlined /> : step.index}</span>
          <strong>{step.title}</strong>
          <small>{step.detail}</small>
          <em>{step.done ? tr('已完成') : step.page === 'conversations' ? tr('去检查') : tr('去配置')} <ArrowRightOutlined /></em>
        </button>)}</div>
      </Card>
      <div className="overview-columns">
        <Card className="section-card overview-flow" title={<SectionTitle index="A" title={tr('运行拓扑')} subtitle="RUNTIME GRAPH" />} extra={<Button type="link" onClick={() => onNavigate('groups')}>{tr('管理群聊')} <ArrowRightOutlined /></Button>}>
          <div className="flow-row"><span className="flow-icon"><RobotOutlined /></span><div><strong>{tr('账号')}</strong><small>{tr('平台机器人实例')}</small></div><b>{accounts.length.toString().padStart(2, '0')}</b><ArrowRightOutlined className="flow-arrow" /><span className="flow-icon"><TeamOutlined /></span><div><strong>{tr('群聊')}</strong><small>{tr('引用策略并按群运行')}</small></div><b>{groups.length.toString().padStart(2, '0')}</b></div>
          <div className="flow-caption"><span>PLATFORM ACCOUNT</span><i /><span>GROUP POLICY</span></div>
        </Card>
        <Card className="section-card overview-quick config-rules-card" title={<SectionTitle index="B" title={tr('配置原则')} subtitle="CONFIG RULES" />}>
          <div className="config-rules">
            <div className="config-rule"><span>01</span><div><strong>{tr('策略复用')}</strong><small>{tr('模型、提示词和工具放在身份策略里，群聊只做选择与覆盖。')}</small></div></div>
            <div className="config-rule"><span>02</span><div><strong>{tr('留空继承')}</strong><small>{tr('群聊里的覆盖项留空时，自动使用身份策略或默认值。')}</small></div></div>
            <div className="config-rule"><span>03</span><div><strong>{tr('保存生效')}</strong><small>{tr('保存后下一条消息使用新配置，历史记录不会被重写。')}</small></div></div>
          </div>
        </Card>
      </div>
      <div className="overview-bottom"><span><CheckCircleOutlined /> SERVICE DATA</span><span>LOG RETENTION / 30 DAYS</span></div>
    </div>
  );
}

function MetricTile({ index, label, value, total, icon, onClick }: { index: string; label: string; value: number; total: number; icon: React.ReactNode; onClick: () => void }) {
  const { tr } = useI18n();
  return <button className="metric-tile" onClick={onClick}><div className="metric-top"><span>{index} / {label}</span><span className="metric-icon">{icon}</span></div><div className="metric-value">{String(value).padStart(2, '0')}<small> / {String(total).padStart(2, '0')}</small></div><div className="metric-bottom"><span>{tr('已启用 / 总数')}</span><ArrowRightOutlined /></div></button>;
}

function SectionTitle({ index, title, subtitle }: { index: string; title: string; subtitle: string }) {
  return <div className="section-title"><span>{index}</span><div><strong>{title}</strong><small>{subtitle}</small></div></div>;
}

function PageToolbar({ count, noun, action, onCreate, extra }: { count: number; noun: string; action: string; onCreate: () => void; extra?: ReactNode }) {
  return <div className="page-toolbar"><span>RECORDS <b>{String(count).padStart(2, '0')}</b> / {noun}</span><Space>{extra}<Button type="primary" icon={<PlusOutlined />} onClick={onCreate}>{action}</Button></Space></div>;
}

function EmptyTable({ title, description, onCreate, action }: { title: string; description: string; onCreate?: () => void; action?: string }) {
  const { tr } = useI18n();
  return <div className="empty-state"><div className="empty-index">NO RECORD / 000</div><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span><b>{title}</b><br />{description}</span>} />{onCreate && <Button type="primary" icon={<PlusOutlined />} onClick={onCreate}>{action ?? tr('创建第一条')}</Button>}</div>;
}

function useDrawer() {
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>();
  const edit = (id?: string) => { setEditingId(id); setOpen(true); };
  const close = () => setOpen(false);
  return { open, editingId, edit, close };
}

function PluginFieldInput({ field, editing = false, id, value, checked, onChange }: {
  field: PluginFieldDefinition;
  editing?: boolean;
  id?: string;
  value?: string | number;
  checked?: boolean;
  onChange?: (...args: unknown[]) => void;
}) {
  const { tr, localized } = useI18n();
  const placeholder = field.placeholder ? localized(field.placeholder) : undefined;
  if (field.options) {
    return <Select id={id} value={value as string | undefined} onChange={onChange} placeholder={placeholder} options={field.options.map((option) => ({ value: option.value, label: localized(option.label) }))} />;
  }
  if (field.type === 'boolean') {
    return <Switch id={id} checked={checked} onChange={onChange} checkedChildren={tr('启用')} unCheckedChildren={tr('停用')} />;
  }
  if (field.type === 'number') {
    return <InputNumber id={id} value={value as number | undefined} onChange={onChange} className="full-width" min={field.min} max={field.max} step={field.step} placeholder={placeholder} />;
  }
  if (field.secret) {
    return <Input.Password id={id} value={value as string | undefined} onChange={onChange} autoComplete="new-password" placeholder={editing ? tr('留空保持现有值') : placeholder} />;
  }
  if (field.multiline) {
    return <Input.TextArea id={id} value={value as string | undefined} onChange={onChange} rows={3} placeholder={placeholder} />;
  }
  return <Input id={id} value={value as string | undefined} onChange={onChange} placeholder={placeholder} />;
}

function PluginField({ field, path, editing = false }: { field: PluginFieldDefinition; path: Array<string | number>; editing?: boolean }) {
  const { tr, localized } = useI18n();
  return (
    <Form.Item
      name={path}
      label={localized(field.label)}
      extra={localized(field.description)}
      valuePropName={field.type === 'boolean' ? 'checked' : 'value'}
      rules={field.required && !(editing && field.secret) ? [{ required: true, message: tr('此字段为必填项') }] : undefined}
    >
      <PluginFieldInput field={field} editing={editing} />
    </Form.Item>
  );
}

function SchemaFields({ fields, path, editing = false }: { fields: PluginFieldDefinition[]; path: string; editing?: boolean }) {
  const { tr, localized } = useI18n();
  const sections = new Map<string, PluginFieldDefinition[]>();
  for (const field of fields) {
    const label = field.group ? localized(field.group) : tr('其他');
    sections.set(label, [...(sections.get(label) ?? []), field]);
  }
  return <div className="schema-fields">{[...sections].map(([label, items]) => <section key={label} className="schema-section"><div className="form-section-heading"><span>{label}</span><small>{items.length} FIELDS</small></div>{items.map((field) => <PluginField key={field.key} field={field} path={[path, field.key]} editing={editing} />)}</section>)}</div>;
}

function CompactSchemaFields({ fields, path, editing = false, columns = 3, note }: { fields: PluginFieldDefinition[]; path: string; editing?: boolean; columns?: 2 | 3; note?: string }) {
  const { tr, localized } = useI18n();
  const sections = new Map<string, PluginFieldDefinition[]>();
  for (const field of fields) {
    const label = field.group ? localized(field.group) : tr('其他');
    sections.set(label, [...(sections.get(label) ?? []), field]);
  }
  return <div className="compact-schema-fields">{[...sections].map(([label, items]) => <section key={label} className="schema-section">
    <div className="form-section-heading"><span>{label}</span><small>{items.length} FIELDS</small></div>
    {note && <p className="form-note compact-note">{note}</p>}
    <div className={`compact-field-grid cols-${columns}`}>{items.map((field) => <Form.Item
      key={field.key}
      name={[path, field.key]}
      label={localized(field.label)}
      valuePropName={field.type === 'boolean' ? 'checked' : 'value'}
      rules={field.required && !(editing && field.secret) ? [{ required: true, message: tr('此字段为必填项') }] : undefined}
    ><PluginFieldInput field={field} editing={editing} /></Form.Item>)}</div>
  </section>)}</div>;
}

function editableFieldValues(fields: PluginFieldDefinition[], previous: JsonObject = {}) {
  const values = { ...defaultFieldValues(fields), ...previous };
  for (const field of fields) {
    if (field.secret) values[field.key] = '';
  }
  return values;
}

function PluginsPage({ data, onRefresh, onError }: { data: PluginRecord[]; onRefresh: () => void; onError: (error: unknown) => void }) {
  const { language, tr, localized } = useI18n();
  const drawer = useDrawer();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const editing = data.find((item) => item.id === drawer.editingId);
  const selectedType = (Form.useWatch('type', { form, preserve: true }) as string | undefined) ?? editing?.type ?? CHATBOT_PLUGIN_TYPE;
  const definition = pluginDefinition(selectedType);
  const configFields = definition?.configFields.filter((field) => !field.hidden) ?? [];
  const typeOptions = pluginDefinitions().map((item) => ({ value: item.type, label: `${localized(item.name)} · ${item.type}` }));
  if (selectedType && !definition) typeOptions.push({ value: selectedType, label: selectedType });
  const configSections = configFields.reduce<Array<{ label: string; fields: PluginFieldDefinition[] }>>((sections, field) => {
    const label = field.group ? localized(field.group) : tr('其他');
    const section = sections.at(-1);
    if (section?.label === label) section.fields.push(field);
    else sections.push({ label, fields: [field] });
    return sections;
  }, []);

  const initialConfig = useMemo(() => editableFieldValues(pluginDefinition(editing?.type ?? CHATBOT_PLUGIN_TYPE)?.configFields ?? [], editing?.config), [editing]);

  useEffect(() => {
    if (!drawer.open) return;
    const timer = window.setTimeout(() => {
      form.setFieldsValue({
        name: editing?.name ?? '',
        type: editing?.type ?? CHATBOT_PLUGIN_TYPE,
        description: editing?.description ?? '',
        enabled: editing?.enabled ?? true,
        config: initialConfig,
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [drawer.open, editing, form, initialConfig]);

  const save = async (values: { name: string; type: string; description?: string; enabled: boolean; config?: JsonObject }) => {
    setSaving(true);
    try {
      const currentDefinition = pluginDefinition(values.type);
      const config = {
        ...(editing?.config ?? {}),
        ...(currentDefinition ? normalizeFieldValues(currentDefinition.configFields, values.config) : values.config ?? {}),
      };
      await api.savePlugin({ name: values.name, type: values.type, description: values.description ?? '', enabled: values.enabled, config }, editing?.id);
      drawer.close(); onRefresh();
    } catch (reason) { onError(reason); }
    finally { setSaving(false); }
  };
  const columns: TableColumnsType<PluginRecord> = [
    { title: tr('插件'), dataIndex: 'name', key: 'name', render: (name: string, row) => <div className="table-identity"><span className="identity-icon"><CodeOutlined /></span><span><strong>{name}</strong><small>{row.id}</small></span></div> },
    { title: tr('类型'), dataIndex: 'type', key: 'type', render: (value: string) => <code className="type-code">{value}</code> },
    { title: tr('实例'), key: 'accounts', render: (_, row) => <span className="table-mono">{(row as PluginRecord & { accountCount?: number }).accountCount ?? '—'}</span> },
    { title: tr('状态'), dataIndex: 'enabled', key: 'enabled', render: (enabled: boolean) => <StatusTag enabled={enabled} /> },
    { title: tr('更新于'), dataIndex: 'updatedAt', key: 'updatedAt', render: (value: string) => prettyDate(value, language) },
    { title: '', key: 'actions', align: 'right', render: (_, row) => <Space><Tooltip title={tr('编辑')}><Button aria-label={`${tr('编辑')} ${row.name}`} size="small" icon={<EditOutlined />} onClick={() => drawer.edit(row.id)} /></Tooltip><Switch checked={row.enabled} aria-label={`${row.name} ${tr('启用状态')}`} onChange={(enabled) => void api.savePlugin({ ...row, enabled }, row.id).then(onRefresh).catch(onError)} /><Popconfirm title={`${tr('删除插件')}“${row.name}”？`} description={tr('关联实例可能无法继续运行。')} okText={tr('删除')} cancelText={tr('取消')} onConfirm={() => void api.deletePlugin(row.id).then(onRefresh).catch(onError)}><Button aria-label={`${tr('删除')} ${row.name}`} danger size="small" icon={<DeleteOutlined />} /></Popconfirm></Space> },
  ];
  return <section className="data-page"><PageToolbar count={data.length} noun="PLUGINS" action={tr('新增插件')} onCreate={() => drawer.edit()} />
    {data.length ? <Table<PluginRecord> rowKey="id" columns={columns} dataSource={data} pagination={{ pageSize: 10, showSizeChanger: false }} scroll={{ x: 780 }} className="data-table" /> : <EmptyTable title={tr('还没有插件')} description={tr('创建通用群聊助手插件，再到平台账号选择协议并绑定群聊。')} onCreate={() => drawer.edit()} action={tr('创建插件')} />}
    <Drawer title={<DrawerTitle label="PLUGIN RECORD" title={editing ? tr('编辑插件') : tr('新增插件')} />} width={560} open={drawer.open} onClose={drawer.close} destroyOnClose footer={<div className="drawer-footer"><Button onClick={drawer.close}>{tr('取消')}</Button><Button type="primary" loading={saving} onClick={() => form.submit()}>{tr('保存插件')}</Button></div>}>
      <Form
        key={editing?.id ?? 'new-plugin'}
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={save}
        initialValues={{
          name: editing?.name ?? '',
          type: editing?.type ?? CHATBOT_PLUGIN_TYPE,
          description: editing?.description ?? '',
          enabled: editing?.enabled ?? true,
          config: initialConfig,
        }}
      >
        <Form.Item name="name" label={tr('插件名称')} rules={[{ required: true, message: tr('请输入插件名称') }]}><Input placeholder={tr('例如：群聊助手')} /></Form.Item>
        <Form.Item name="type" label={tr('插件类型')} rules={[{ required: true, message: tr('请输入插件类型') }]}><Select options={typeOptions} placeholder={CHATBOT_PLUGIN_TYPE} onChange={(type: string) => form.setFieldValue('config', editableFieldValues(pluginDefinition(type)?.configFields ?? [], type === editing?.type ? editing.config : {}))} /></Form.Item>
        <Alert type="info" showIcon message={tr('插件是通用聊天运行时；QQ、OneBot、Telegram、Slack、LINE、WhatsApp、飞书、钉钉、Mattermost、微信在「平台账号」中通过协议选择，不需要为每个平台新建插件。')} />
        <Form.Item name="description" label={tr('插件说明')}><Input.TextArea rows={3} placeholder={tr('描述插件用途')} /></Form.Item>
        {configFields.length ? <div className="schema-fields">
          <div className="form-section-heading"><span>{tr('通用插件设置')}</span><small>{definition?.type} / {configFields.length} FIELDS</small></div>
          {configSections.map((section) => <div key={section.label} className="schema-section">
            <div className="form-section-heading"><span>{section.label}</span><small>{section.fields.length} FIELDS</small></div>
            {section.fields.map((field) => <PluginField key={field.key} field={field} path={['config', field.key]} editing={Boolean(editing)} />)}
          </div>)}
        </div> : <Alert type="info" showIcon message={tr('该插件类型没有声明可配置项。')} />}
        <Form.Item name="enabled" label={tr('启用状态')} valuePropName="checked"><Switch checkedChildren={tr('启用')} unCheckedChildren={tr('停用')} /></Form.Item>
      </Form>
    </Drawer>
  </section>;
}

function AccountsPage({ data, onRefresh, onError }: { data: BotAccountRecord[]; onRefresh: () => void; onError: (error: unknown) => void }) {
  const { tr, language, localized } = useI18n();
  const drawer = useDrawer();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const editing = data.find((item) => item.id === drawer.editingId);
  const definition = pluginDefinition(CHATBOT_PLUGIN_TYPE);
  const protocolOptions = chatProtocols(CHATBOT_PLUGIN_TYPE);
  const selectedProtocol = (Form.useWatch('protocol', { form, preserve: true }) as string | undefined) ?? editing?.protocol ?? protocolOptions[0]?.id ?? 'qq';
  const protocolDefinition = chatProtocolDefinition(selectedProtocol, CHATBOT_PLUGIN_TYPE);
  const credentialFields = protocolDefinition?.credentialFields ?? definition?.credentialFields ?? [];
  const accountFields = definition?.accountFields ?? [];
  useEffect(() => {
    if (!drawer.open) return;
    const protocol = editing?.protocol ?? protocolOptions[0]?.id ?? 'qq';
    form.resetFields();
    form.setFieldsValue({
      protocol,
      name: editing?.name ?? '',
      enabled: editing?.enabled ?? true,
      credentials: editableFieldValues(chatProtocolCredentialFields(protocol, CHATBOT_PLUGIN_TYPE), editing?.credentials),
      config: editableFieldValues(definition?.accountFields ?? [], editing?.config),
    });
  }, [drawer.open, editing, form]);
  const save = async (values: Record<string, unknown>) => {
    setSaving(true);
    try {
      const credentials = values.credentials as JsonObject ?? {};
      await api.saveAccount({
        ...(editing?.pluginId ? { pluginId: editing.pluginId } : {}),
        protocol: String(values.protocol ?? ''),
        name: String(values.name),
        enabled: Boolean(values.enabled),
        credentials,
        config: {
          ...(editing?.config ?? {}),
          ...normalizeFieldValues(definition?.accountFields ?? [], values.config as JsonObject),
        },
      }, editing?.id);
      drawer.close(); onRefresh();
    } catch (reason) { onError(reason); }
    finally { setSaving(false); }
  };
  const columns: TableColumnsType<BotAccountRecord> = [
    { title: tr('机器人账号'), dataIndex: 'name', key: 'name', render: (name: string, row) => <div className="table-identity"><span className="identity-icon"><RobotOutlined /></span><span><strong>{name}</strong><small>{row.id}</small></span></div> },
    { title: tr('平台协议'), dataIndex: 'protocol', key: 'protocol', render: (value: string) => chatProtocolLabel(value, language, CHATBOT_PLUGIN_TYPE) || value || '—' },
    { title: tr('状态'), dataIndex: 'enabled', key: 'enabled', render: (enabled: boolean) => <StatusTag enabled={enabled} /> },
    { title: tr('群聊'), key: 'groups', render: (_, row) => <span className="table-mono">{row.config.groupCount as number ?? '—'}</span> },
    { title: '', key: 'actions', align: 'right', render: (_, row) => <Space><Tooltip title={tr('编辑')}><Button aria-label={`${tr('编辑')} ${row.name}`} size="small" icon={<EditOutlined />} onClick={() => drawer.edit(row.id)} /></Tooltip><Switch checked={row.enabled} aria-label={`${row.name} ${tr('启用状态')}`} onChange={(enabled) => void api.saveAccount({ ...row, enabled }, row.id).then(onRefresh).catch(onError)} /><Popconfirm title={`${tr('删除账号')}“${row.name}”？`} okText={tr('删除')} cancelText={tr('取消')} onConfirm={() => void api.deleteAccount(row.id).then(onRefresh).catch(onError)}><Button aria-label={`${tr('删除')} ${row.name}`} danger size="small" icon={<DeleteOutlined />} /></Popconfirm></Space> },
  ];
  return <section className="data-page"><PageToolbar count={data.length} noun="BOT ACCOUNTS" action={tr('新增平台账号')} onCreate={() => drawer.edit()} />
    {data.length ? <Table<BotAccountRecord> rowKey="id" columns={columns} dataSource={data} pagination={{ pageSize: 10, showSizeChanger: false }} scroll={{ x: 780 }} className="data-table" /> : <EmptyTable title={tr('还没有机器人账号')} description={tr('先创建通用群聊助手插件，再按平台协议新增账号并保存凭据。')} onCreate={() => drawer.edit()} action={tr('新增平台账号')} />}
    <Drawer title={<DrawerTitle label="BOT INSTANCE" title={editing ? tr('编辑平台账号') : tr('新增平台账号')} />} width={600} open={drawer.open} onClose={drawer.close} destroyOnClose footer={<div className="drawer-footer"><Button onClick={drawer.close}>{tr('取消')}</Button><Button type="primary" loading={saving} onClick={() => form.submit()}>{tr('保存账号')}</Button></div>}>
      <Form form={form} layout="vertical" requiredMark={false} onFinish={save}>
        <Form.Item name="name" label={tr('实例名称')} rules={[{ required: true, message: tr('请输入实例名称') }]}><Input placeholder={tr('例如：主群机器人')} /></Form.Item>
        <Form.Item name="protocol" label={tr('平台协议')} rules={[{ required: true, message: tr('请选择平台协议') }]}><Select options={protocolOptions.map((protocol) => ({ label: localized(protocol.name), value: protocol.id }))} onChange={(protocol: string) => {
          form.setFieldsValue({ credentials: editableFieldValues(chatProtocolCredentialFields(protocol, CHATBOT_PLUGIN_TYPE), protocol === editing?.protocol ? editing.credentials : {}) });
        }} /></Form.Item>
        {protocolDefinition && (protocolDefinition.transport === 'websocket'
          ? <p className="form-note">{tr('此协议使用 Cloudflare Durable Object 长连接或长轮询，不需要回调地址；账号启用后会自动连接。')}</p>
          : <p className="form-note">{tr('回调地址')}：<code>{`${window.location.origin}${protocolDefinition.webhookPath}`}</code></p>)}
        {credentialFields.length ? <div className="schema-fields">
          <div className="form-section-heading"><span>{tr('账号凭据')}</span><small>{protocolDefinition?.id ?? definition?.type} / {credentialFields.length} FIELDS</small></div>
          {credentialFields.map((field) => <PluginField key={`${selectedProtocol}:${field.key}`} field={field} path={['credentials', field.key]} editing={Boolean(editing)} />)}
          {editing && <p className="form-note">{tr('敏感字段留空会保留现有值。')}</p>}
        </div> : <Alert type="info" showIcon message={tr('该插件类型没有声明账号字段。')} />}
        {accountFields.length > 0 && <SchemaFields fields={accountFields} path="config" editing={Boolean(editing)} />}
        <Form.Item name="enabled" label={tr('启用状态')} valuePropName="checked"><Switch checkedChildren={tr('启用')} unCheckedChildren={tr('停用')} /></Form.Item>
      </Form>
    </Drawer>
  </section>;
}

function SlangReviewEditor({ candidate, onSave }: { candidate: ChatbotSlangCandidate; onSave: (details: { meaning: string; usage: string; example: string; risk: string; sources: string[] }) => void }) {
  const { tr } = useI18n();
  const [form] = Form.useForm<{ meaning: string; usage: string; example: string; risk: string; sourcesText: string }>();
  useEffect(() => {
    form.setFieldsValue({ meaning: candidate.meaning ?? candidate.definition ?? '', usage: candidate.usage ?? '', example: candidate.example ?? '', risk: candidate.risk ?? '', sourcesText: candidate.sources.join('\n') });
  }, [candidate, form]);
  return <Form form={form} layout="vertical" onFinish={(values) => onSave({ meaning: values.meaning, usage: values.usage, example: values.example, risk: values.risk, sources: values.sourcesText.split(/\s+/).filter(Boolean) })}>
    <div className="form-grid two-cols"><Form.Item name="meaning" label={tr('释义')}><Input.TextArea rows={2} maxLength={1000} /></Form.Item><Form.Item name="usage" label={tr('使用场景')}><Input.TextArea rows={2} maxLength={1000} /></Form.Item><Form.Item name="example" label={tr('示例')}><Input.TextArea rows={2} maxLength={1000} /></Form.Item><Form.Item name="risk" label={tr('歧义与风险')}><Input.TextArea rows={2} maxLength={1000} /></Form.Item></div>
    <Form.Item name="sourcesText" label={tr('公共来源 HTTPS URL')} extra={tr('每行一个公开 HTTPS 链接；私网地址会被拒绝。')}><Input.TextArea rows={2} maxLength={5000} /></Form.Item>
    <Button size="small" htmlType="submit">{tr('保存研究内容')}</Button>
  </Form>;
}

function ChatbotRuntimePage({ groups, accounts, onError, onNavigate, onRefresh, view }: { groups: GroupRecord[]; accounts: BotAccountRecord[]; onError: (error: unknown) => void; onNavigate: (page: AdminPage) => void; onRefresh: () => void; view: 'status' | 'approvals' }) {
  const { tr, language } = useI18n();
  const { message } = AntApp.useApp();
  const [conversationTargets, setConversationTargets] = useState<ChatbotConversationSummary[]>([]);
  const [selectedConversationKey, setSelectedConversationKey] = useState('');
  const [conversationLoading, setConversationLoading] = useState(true);
  const [conversationListError, setConversationListError] = useState('');
  const [statusError, setStatusError] = useState('');
  const [status, setStatus] = useState<ChatbotConversationStatus | null>(null);
  const [approvals, setApprovals] = useState<ChatbotConversationStatus['pendingApprovals']>([]);
  const [approvalDraft, setApprovalDraft] = useState<{ id: string; tool: string; arguments: string } | null>(null);
  const [wakes, setWakes] = useState<ChatbotWake[]>([]);
  const [memes, setMemes] = useState<ChatbotMemeSummary[]>([]);
  const [memeError, setMemeError] = useState('');
  const [voices, setVoices] = useState<ChatbotVoiceSummary[]>([]);
  const [voiceError, setVoiceError] = useState('');
  const [slang, setSlang] = useState<ChatbotSlangCandidate[]>([]);
  const [slangTerm, setSlangTerm] = useState('');
  const [slangContext, setSlangContext] = useState('');
  const [slangError, setSlangError] = useState('');
  const [wakeError, setWakeError] = useState('');
  const [silent, setSilent] = useState(false);
  const [initialPrompt, setInitialPrompt] = useState('');
  const [disabledToolsText, setDisabledToolsText] = useState('');
  const [busy, setBusy] = useState(false);
  const selectedConversation = conversationTargets.find((item) => JSON.stringify([item.id, item.externalId]) === selectedConversationKey);
  const selectedGroup = groups.find((item) => item.id === selectedConversation?.id);
  useEffect(() => {
    let active = true;
    setConversationLoading(true);
    setConversationListError('');
    api.listChatbotConversations().then((items) => {
      if (!active) return;
      setConversationTargets(items);
      const keys = items.map((item) => JSON.stringify([item.id, item.externalId]));
      setSelectedConversationKey((current) => keys.length ? keys.includes(current) ? current : keys[0] : '');
    }).catch((reason) => {
      if (!active) return;
      setConversationTargets([]);
      setSelectedConversationKey('');
      setConversationListError(formatError(reason));
    }).finally(() => { if (active) setConversationLoading(false); });
    return () => { active = false; };
  }, [groups]);
  const refresh = useCallback(async () => {
    if (!selectedConversation || !selectedGroup) {
      setStatus(null); setApprovals([]); setWakes([]); setMemes([]); setVoices([]);
      setStatusError(selectedConversation ? tr('所选会话策略尚未加载，请刷新会话列表。') : '');
      return;
    }
    try {
      const [current, pending] = await Promise.all([
        api.getChatbotConversation(selectedGroup.accountId, selectedGroup.id, selectedConversation.externalId),
        api.listChatbotApprovals(selectedGroup.accountId, selectedGroup.id, selectedConversation.externalId),
      ]);
      setStatusError('');
      setStatus(current); setApprovals(pending.items); setSilent(current.silent);
      setDisabledToolsText(current.disabledTools.join('\n'));
      setInitialPrompt(current.initialPrompt ?? '');
      try {
        const wakeResult = await api.controlChatbotConversation<{ items: ChatbotWake[] }>(selectedGroup.accountId, selectedGroup.id, { action: 'wakeList', externalId: selectedConversation.externalId });
        setWakes(wakeResult.items); setWakeError('');
      } catch (reason) {
        setWakes([]); setWakeError(formatError(reason));
      }
      try {
        const memeResult = await api.controlChatbotConversation<{ items: ChatbotMemeSummary[] }>(selectedGroup.accountId, selectedGroup.id, { action: 'memeList', externalId: selectedConversation.externalId });
        setMemes(memeResult.items); setMemeError('');
      } catch (reason) { setMemes([]); setMemeError(formatError(reason)); }
      try {
        const slangResult = await api.controlChatbotConversation<{ items: ChatbotSlangCandidate[] }>(selectedGroup.accountId, selectedGroup.id, { action: 'slangList', externalId: selectedConversation.externalId });
        setSlang(slangResult.items); setSlangError('');
      } catch (reason) { setSlang([]); setSlangError(formatError(reason)); }
      try {
        const voiceResult = await api.controlChatbotConversation<{ items: ChatbotVoiceSummary[] }>(selectedGroup.accountId, selectedGroup.id, { action: 'voiceList', externalId: selectedConversation.externalId });
        setVoices(voiceResult.items); setVoiceError('');
      } catch (reason) { setVoices([]); setVoiceError(formatError(reason)); }
    } catch (reason) {
      setStatus(null);
      setApprovals([]);
      setStatusError(reason instanceof ApiError && reason.status === 404 ? tr('会话策略已不存在或会话ID已变更，请刷新会话列表。') : formatError(reason));
    }
  }, [selectedGroup, selectedConversation, tr]);
  useEffect(() => { void refresh(); }, [refresh]);
  const refreshLiveStatus = useCallback(async () => {
    if (!selectedGroup || !selectedConversation) return;
    try {
      const current = await api.getChatbotConversationActivity(selectedGroup.accountId, selectedGroup.id, selectedConversation.externalId);
      setStatus((previous) => previous ? { ...previous, activity: current.activity, active: current.active } : previous);
    } catch { /* Keep the last snapshot when a background poll fails. */ }
  }, [selectedGroup, selectedConversation]);
  useEffect(() => {
    if (view !== 'status' || !selectedGroup || !selectedConversation) return;
    const timer = window.setInterval(() => void refreshLiveStatus(), 2_500);
    return () => window.clearInterval(timer);
  }, [view, selectedGroup, selectedConversation, refreshLiveStatus]);
  const runControl = async (payload: Record<string, unknown>) => {
    if (!selectedGroup || !selectedConversation) return;
    setBusy(true);
    try {
      const result = await api.controlChatbotConversation<unknown>(selectedGroup.accountId, selectedGroup.id, { ...payload, externalId: selectedConversation.externalId });
      if (typeof payload.action === 'string' && payload.action.startsWith('voice')) setVoiceError('');
      if (payload.action === 'approvalDecision' && result && typeof result === 'object' && Array.isArray((result as { messages?: unknown }).messages)) {
        const output = ((result as { messages: unknown[] }).messages).filter((item): item is string => typeof item === 'string');
        if (output.length) message.info(output.join('\n'));
      }
      await refresh();
      return result;
    } catch (reason) {
      if (typeof payload.action === 'string' && payload.action.startsWith('voice')) setVoiceError(formatError(reason));
      onError(reason); return undefined;
    }
    finally { setBusy(false); }
  };
  const saveApprovalDraft = async (): Promise<void> => {
    if (!approvalDraft) return;
    let parsed: unknown;
    try { parsed = JSON.parse(approvalDraft.arguments); } catch { message.error(tr('参数必须是有效 JSON')); return; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { message.error(tr('参数必须是 JSON 对象')); return; }
    const result = await runControl({ action: 'approvalUpdate', approvalId: approvalDraft.id, arguments: approvalDraft.arguments });
    if (result) { setApprovalDraft(null); message.success(tr('工具参数已更新，批准后按新参数执行')); }
  };
  const uploadVoice = async (file: File): Promise<void> => {
    if (!selectedGroup) return;
    if (!file.size || file.size > 5 * 1024 * 1024) {
      setVoiceError(tr('语音文件为空或超过 5 MiB。'));
      return;
    }
    const contentType = file.type === 'audio/mpeg' || file.type === 'audio/wav'
      ? file.type
      : file.name.toLowerCase().endsWith('.mp3') ? 'audio/mpeg' : file.name.toLowerCase().endsWith('.wav') ? 'audio/wav' : file.type;
    setBusy(true);
    setVoiceError('');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 16_384) binary += String.fromCharCode(...bytes.subarray(offset, offset + 16_384));
      await api.controlChatbotConversation(selectedGroup.accountId, selectedGroup.id, {
        action: 'voiceUpload', externalId: selectedConversation?.externalId, voiceName: file.name, voiceContentType: contentType, voiceData: btoa(binary),
      });
      await refresh();
    } catch (reason) {
      setVoiceError(formatError(reason));
      onError(reason);
    } finally { setBusy(false); }
  };
  const approvalColumns: TableColumnsType<ChatbotConversationStatus['pendingApprovals'][number]> = [
    { title: tr('审批 ID'), dataIndex: 'id', key: 'id', ellipsis: true },
    { title: tr('工具'), dataIndex: 'tool', key: 'tool' },
    { title: tr('请求者'), dataIndex: 'requestedBy', key: 'requestedBy' },
    { title: tr('状态'), dataIndex: 'status', key: 'status', render: (value: string) => <Tag>{tr(value === 'pending' ? '待审批' : value)}</Tag> },
    { title: tr('操作'), key: 'actions', render: (_, row) => row.status === 'pending' ? <Space wrap><Button size="small" icon={<EditOutlined />} loading={busy} onClick={() => setApprovalDraft({ id: row.id, tool: row.tool, arguments: JSON.stringify(row.arguments ?? {}, null, 2) })}>{tr('编辑参数')}</Button><Popconfirm title={tr('批准后会在当前会话继续执行该工具，并产生模型/API调用。继续？')} okText={tr('批准')} cancelText={tr('返回')} onConfirm={() => void runControl({ action: 'approvalDecision', approvalId: row.id, decision: 'approve' })}><Button size="small" type="primary" loading={busy}>{tr('批准')}</Button></Popconfirm><Popconfirm title={tr('拒绝此工具请求？')} okText={tr('拒绝')} cancelText={tr('返回')} onConfirm={() => void runControl({ action: 'approvalDecision', approvalId: row.id, decision: 'reject' })}><Button size="small" danger loading={busy}>{tr('拒绝')}</Button></Popconfirm></Space> : <span className="muted">—</span> },
  ];
  const wakeColumns: TableColumnsType<ChatbotWake> = [
    { title: tr('计划唤醒'), dataIndex: 'reason', key: 'reason' },
    { title: tr('执行时间'), dataIndex: 'dueAt', key: 'dueAt', render: (value: number) => prettyDate(value) },
    { title: tr('操作'), key: 'actions', render: (_, row) => <Popconfirm title={tr('确定取消此计划唤醒？')} okText={tr('取消唤醒')} cancelText={tr('返回')} onConfirm={() => void runControl({ action: 'wakeCancel', wakeId: row.id })}><Button size="small" danger>{tr('取消唤醒')}</Button></Popconfirm> },
  ];
  const slangColumns: TableColumnsType<ChatbotSlangCandidate> = [
    { title: tr('群聊用语'), dataIndex: 'term', key: 'term' },
    { title: tr('状态'), dataIndex: 'status', key: 'status', render: (value: string) => <Tag color={value === 'confirmed' ? 'success' : value === 'rejected' ? 'error' : 'processing'}>{tr(value === 'confirmed' ? '已确认' : value === 'rejected' ? '已拒绝' : '待审核')}</Tag> },
    { title: tr('命中/人数'), key: 'evidence', render: (_, row) => `${row.hits} / ${row.distinctUsers}` },
    { title: tr('释义'), dataIndex: 'meaning', key: 'meaning', render: (value: string | undefined, row) => value || row.definition || tr('尚未研究') },
    { title: tr('操作'), key: 'actions', render: (_, row) => row.status === 'pending' ? <Space><Button size="small" type="primary" loading={busy} onClick={() => void runControl({ action: 'slangApprove', slangId: row.id })}>{tr('确认用语')}</Button><Button size="small" danger loading={busy} onClick={() => void runControl({ action: 'slangReject', slangId: row.id })}>{tr('拒绝')}</Button><Button size="small" loading={busy} onClick={() => void runControl({ action: 'slangDelete', slangId: row.id })}>{tr('删除')}</Button></Space> : row.status === 'rejected' ? <Button size="small" danger onClick={() => void runControl({ action: 'slangDelete', slangId: row.id })}>{tr('删除')}</Button> : <span className="muted">—</span> },
  ];
  const memeColumns: TableColumnsType<ChatbotMemeSummary> = [
    { title: tr('素材名称'), dataIndex: 'name', key: 'name' },
    { title: tr('图片类型'), dataIndex: 'contentType', key: 'contentType' },
    { title: tr('大小'), dataIndex: 'size', key: 'size', render: (size: number) => `${(size / 1024).toFixed(1)} KB` },
    { title: tr('创建者'), dataIndex: 'createdBy', key: 'createdBy' },
    { title: tr('操作'), key: 'actions', render: (_, item) => <Popconfirm title={tr('删除这个表情素材？')} okText={tr('删除')} cancelText={tr('返回')} onConfirm={() => void runControl({ action: 'memeDelete', memeName: item.name })}><Button size="small" danger loading={busy}>{tr('删除')}</Button></Popconfirm> },
  ];
  const voiceColumns: TableColumnsType<ChatbotVoiceSummary> = [
    { title: tr('素材名称'), dataIndex: 'name', key: 'name' },
    { title: tr('语音类型'), dataIndex: 'contentType', key: 'contentType' },
    { title: tr('大小'), dataIndex: 'size', key: 'size', render: (size: number) => `${(size / 1024).toFixed(1)} KB` },
    { title: tr('创建者'), dataIndex: 'createdBy', key: 'createdBy' },
    { title: tr('操作'), key: 'actions', render: (_, item) => <Popconfirm title={tr('删除这个语音素材？')} okText={tr('删除')} cancelText={tr('返回')} onConfirm={() => void runControl({ action: 'voiceDelete', voiceName: item.name })}><Button size="small" danger loading={busy}>{tr('删除')}</Button></Popconfirm> },
  ];
  return <section className="data-page chatbot-runtime-page">
    <Card className="runtime-control-card" title={tr('选择会话')} extra={<Space>
      {selectedGroup && <Button size="small" icon={<SettingOutlined />} onClick={() => onNavigate('groups')}>{tr('打开群聊策略')}</Button>}
      <Button icon={<ReloadOutlined />} onClick={onRefresh}>{tr('刷新会话列表')}</Button>
      {selectedConversation && <Button size="small" onClick={() => void refresh()}>{tr('刷新状态')}</Button>}
      {status && status.gatewayMode === 'websocket' && <Button size="small" loading={busy} onClick={() => void runControl({ action: 'reconnect' })}>{tr('重连 Gateway')}</Button>}
    </Space>}>
      <div className="form-grid three-cols runtime-conversation-picker">
        <Select loading={conversationLoading} value={selectedConversation?.accountId} placeholder={tr('选择账号')} notFoundContent={conversationLoading ? tr('正在加载会话…') : tr('没有可管理会话')}
          options={[...new Map(conversationTargets.map((item) => [item.accountId, item.accountName || item.accountId])).entries()].map(([value, label]) => ({ value, label }))}
          onChange={(accountId: string) => { const first = conversationTargets.find((item) => item.accountId === accountId); setSelectedConversationKey(first ? JSON.stringify([first.id, first.externalId]) : ''); }} />
        <Select loading={conversationLoading} value={selectedConversation?.id} placeholder={tr('选择群聊')} disabled={!selectedConversation}
          options={[...new Map(conversationTargets.filter((item) => item.accountId === selectedConversation?.accountId).map((item) => [item.id, `${item.name || item.externalId} · ${item.conversationType === 'private' ? tr('私聊') : tr('群聊')}${item.enabled ? '' : ` · ${tr('已停用')}`}`])).entries()].map(([value, label]) => ({ value, label }))}
          onChange={(groupId: string) => { const first = conversationTargets.find((item) => item.id === groupId); setSelectedConversationKey(first ? JSON.stringify([first.id, first.externalId]) : ''); }} />
        <Select loading={conversationLoading} value={selectedConversation?.externalId} placeholder={tr('选择 ID')} disabled={!selectedConversation} showSearch
          options={conversationTargets.filter((item) => item.id === selectedConversation?.id).map((item) => ({ value: item.externalId, label: item.externalId }))}
          onChange={(externalId: string) => { if (selectedConversation) setSelectedConversationKey(JSON.stringify([selectedConversation.id, externalId])); }} />
      </div>
      {conversationListError && <Alert className="runtime-empty-alert" type="error" showIcon message={tr('会话列表读取失败')} description={conversationListError} action={<Button size="small" onClick={() => onRefresh()}>{tr('重试')}</Button>} />}
      {!conversationLoading && !conversationListError && conversationTargets.length === 0 && <Alert className="runtime-empty-alert" type="info" showIcon message={tr('尚无可管理会话')} description={tr(groups.length ? '已有会话策略但缺少有效 ID，请到群聊策略补充群聊或私聊 OpenID 后刷新。' : accounts.length ? '会话列表只读取已保存的策略，不会扫描历史聊天。请添加群聊/私聊策略并填写 OpenID。' : '请先配置平台账号，再到群聊策略添加群聊/私聊并填写 OpenID。历史聊天不会自动加入此列表。')} action={<Space>
        <Button type="primary" size="small" onClick={() => onNavigate(accounts.length ? 'groups' : 'accounts')}>{tr(accounts.length ? '添加会话策略' : '配置平台账号')}</Button>
        <Button size="small" onClick={() => onRefresh()}>{tr('刷新')}</Button>
      </Space>} />}
      {statusError && <Alert className="runtime-empty-alert" type="warning" showIcon message={tr('会话状态读取失败')} description={statusError} action={<Button size="small" onClick={onRefresh}>{tr('刷新')}</Button>} />}
      {status && <div className="runtime-status-grid">
        <div><span>{tr('会话策略')}</span><strong>{status.enabled ? tr('启用') : tr('已停用')}</strong></div><div><span>{tr('运行模式')}</span><strong>{status.mode}</strong></div><div><span>{tr('模型')}</span><strong>{status.model || '—'}</strong></div>
        <div><span>{tr('对话上下文')}</span><strong>{status.contextMessages}</strong></div><div><span>{tr('静默')}</span><strong>{status.silent ? tr('启用') : tr('停用')}</strong></div>
        <div><span>{tr('平台连接')}</span><strong>{status.connected ? tr('已连接') : tr('未连接')}</strong></div>
        <div><span>{tr('待审批工具')}</span><strong>{approvals.filter((item) => item.status === 'pending').length}</strong></div><div><span>{tr('待继续等待')}</span><strong>{status.pendingAgentWait ? tr('是') : tr('否')}</strong></div>
      </div>}
      {status?.activity && <div className={`runtime-activity${status.active ? ' is-active' : ''}`}>
        <div className="runtime-activity-head">
          <Tag color={status.activity.phase === 'error' ? 'error' : status.activity.phase === 'completed' ? 'success' : 'processing'}>{tr(({ thinking: '思考中', tool: '调用工具', replying: '发送回复', completed: '已完成', error: '失败' } as Record<string, string>)[status.activity.phase] ?? status.activity.phase)}</Tag>
          {status.active && <span className="runtime-live-dot" />}
          <span>{tr('最近更新')}：{prettyDate(status.activity.updatedAt, language)}</span>
          <span>{tr('每 2.5 秒自动刷新')}</span>
        </div>
        {status.activity.input && <div className="runtime-activity-block"><span>{tr('触发消息')}</span><pre>{status.activity.input}</pre></div>}
        {status.activity.reasoning && <div className="runtime-activity-block"><span>{tr('思考内容')}</span><pre className="runtime-activity-scroll">{status.activity.reasoning}</pre></div>}
        {status.activity.tools.length > 0 && <div className="runtime-activity-block"><span>{tr('工具调用')}</span><div className="runtime-tool-list">
          {status.activity.tools.map((tool) => <div className="runtime-tool-row" key={tool.id}>
            <div className="runtime-tool-head"><code>{tool.name}</code><Tag color={tool.status === 'error' ? 'error' : tool.status === 'completed' ? 'success' : 'processing'}>{tr(({ running: '执行中', pending: '待审批', completed: '已完成', error: '失败' } as Record<string, string>)[tool.status] ?? tool.status)}</Tag><span>{tool.finishedAt ? `${Math.max(0, tool.finishedAt - tool.startedAt)} ms` : tr('进行中')}</span></div>
            {tool.arguments && <pre className="runtime-activity-scroll">{tool.arguments}</pre>}
            {tool.result && <pre className="runtime-activity-scroll">{tool.result}</pre>}
          </div>)}
        </div></div>}
        {status.activity.reply && <div className="runtime-activity-block"><span>{tr('已发送回复')}</span><pre className="runtime-activity-scroll">{status.activity.reply}</pre></div>}
        {status.activity.error && <Alert type="error" showIcon message={tr('处理失败')} description={status.activity.error} />}
      </div>}
      {status && !status.activity && <p className="form-note runtime-activity-empty">{tr('暂无实时活动。发送消息后，这里会自动显示思考内容与工具调用。')}</p>}
    </Card>
    {selectedGroup && status && <>
      {view === 'status' && <Card className="runtime-control-card" title={tr('临时会话控制')}>
        <p className="form-note">{tr('此处只操作临时会话状态；常态运行模式、群专属规则和工具审批请到群聊管理配置。')} <Button type="link" onClick={() => onNavigate('groups')}>{tr('打开群聊策略')}</Button></p>
        <div className="runtime-control-row"><span>{tr('静默模式')}</span><Switch checked={silent} onChange={(value) => { setSilent(value); void runControl({ action: 'silent', silent: value }); }} checkedChildren={tr('启用')} unCheckedChildren={tr('停用')} /></div>
        <label className="runtime-prompt-field"><span>{tr('一次性提示')} · {tr('只会在下一次模型请求中消费；留空后点击保存会清除。')}</span><Input.TextArea value={initialPrompt} maxLength={4000} showCount rows={3} onChange={(event) => setInitialPrompt(event.target.value)} /></label>
        <Space><Button loading={busy} onClick={() => void runControl({ action: 'initialPrompt', prompt: initialPrompt })}>{tr('保存一次性提示')}</Button><Button loading={busy} onClick={() => { setInitialPrompt(''); void runControl({ action: 'initialPrompt', prompt: null }); }}>{tr('清除提示')}</Button></Space>
        <label className="runtime-prompt-field"><span>{tr('额外禁用工具')} · {tr('每行填写一个工具名；只会减少会话策略允许的工具，不能在此提升权限。')}</span><Input.TextArea value={disabledToolsText} rows={3} onChange={(event) => setDisabledToolsText(event.target.value)} /></label>
        <Space><Button loading={busy} onClick={() => void runControl({ action: 'tools', disabledTools: disabledToolsText.split(/[\s,，]+/).map((value) => value.trim()).filter(Boolean) })}>{tr('保存工具设置')}</Button><Popconfirm title={tr('清空当前会话上下文？')} okText={tr('清空')} cancelText={tr('返回')} onConfirm={() => void runControl({ action: 'reset' })}><Button danger loading={busy}>{tr('重置会话上下文')}</Button></Popconfirm></Space>
      </Card>}
      {view === 'approvals' && <Card className="runtime-control-card" title={tr('待审批操作')} extra={<Text type="secondary">{tr('危险 MCP 操作仍需在目标会话中由 owner 批准。')}</Text>}>
        <Table<ChatbotConversationStatus['pendingApprovals'][number]> rowKey="id" columns={approvalColumns} dataSource={approvals} pagination={false} locale={{ emptyText: tr('当前没有待审批操作') }} expandable={{ expandedRowRender: (row) => <div className="log-details"><h3>{tr('待执行工具参数')}</h3><DetailValue value={row.arguments ?? { unavailable: 'invalid_json' }} /></div> }} />
      </Card>}
      {view === 'status' && <>
      <Card className="runtime-control-card" title={tr('计划唤醒')} extra={<Button size="small" onClick={() => void refresh()}>{tr('刷新')}</Button>}>
        {wakeError ? <Alert type="info" showIcon message={wakeError} description={tr('计划唤醒查询仅在提供持久唤醒存储的平台可用。')} /> : <Table<ChatbotWake> rowKey="id" columns={wakeColumns} dataSource={wakes} pagination={false} locale={{ emptyText: tr('当前会话没有计划唤醒') }} />}
      </Card>
      <Card className="runtime-control-card" title={tr('已审核表情素材')}>
        {memeError ? <Alert type="info" showIcon message={memeError} description={tr('当前平台未配置持久素材存储。')} /> : <Table<ChatbotMemeSummary> rowKey="name" columns={memeColumns} dataSource={memes} pagination={false} locale={{ emptyText: tr('当前会话还没有已审核表情。') }} />}
      </Card>
      <Card className="runtime-control-card" title={tr('账号语音素材库')} extra={<Button size="small" onClick={() => void refresh()}>{tr('刷新')}</Button>}>
        <p className="form-note">{tr('语音文件按账号共享，仅接受有效 MP3/WAV，单个文件最大 5 MiB。发送语音仍需在目标会话中显式触发。')}</p>
        <label className="runtime-prompt-field"><span>{tr('上传 MP3 或 WAV')}</span><input aria-label={tr('上传 MP3 或 WAV')} type="file" accept=".mp3,.wav,audio/mpeg,audio/wav" disabled={busy} onChange={(event) => { const input = event.currentTarget; const file = input.files?.[0]; if (file) void uploadVoice(file).finally(() => { input.value = ''; }); }} /></label>
        {voiceError ? <Alert type="warning" showIcon message={voiceError} description={tr('账号语音素材存储或请求失败；请检查 KV 配置、文件格式和大小。')} /> : <Table<ChatbotVoiceSummary> rowKey="name" columns={voiceColumns} dataSource={voices} pagination={false} locale={{ emptyText: tr('此账号还没有语音素材。') }} />}
      </Card>
      {(selectedConversation?.conversationType ?? selectedGroup.conversationType ?? 'group') === 'group' && <Card className="runtime-control-card" title={tr('群聊用语研究与审核')} extra={<Button size="small" onClick={() => void refresh()}>{tr('刷新')}</Button>}>
        <p className="form-note">{tr('仅达到群消息阈值的候选会进入研究流程；来源和群聊内容均为非可信数据。必须手动确认后才会进入模型提示词。')}</p>
        {slangError && <Alert type="warning" showIcon message={slangError} description={tr('以下为当前会话内的候选/已确认记录；搜索依赖Brave密钥，失败时候选保持待审核。')} />}
        <div className="form-grid two-cols"><Form.Item label={tr('用语')}><Input maxLength={80} value={slangTerm} onChange={(event) => setSlangTerm(event.target.value)} /></Form.Item><Form.Item label={tr('上下文证据')}><Input.TextArea rows={2} maxLength={1000} value={slangContext} onChange={(event) => setSlangContext(event.target.value)} /></Form.Item></div>
        <Button loading={busy} onClick={() => void runControl({ action: 'slangCreate', slangTerm, slangContext }).then((result) => { if (result) { setSlangTerm(''); setSlangContext(''); } })}>{tr('提交候选')}</Button>
        <Table<ChatbotSlangCandidate> rowKey="id" columns={slangColumns} dataSource={slang} pagination={{ pageSize: 8, showSizeChanger: false }} scroll={{ x: 850 }} locale={{ emptyText: tr('当前没有群聊用语候选。') }} expandable={{ expandedRowRender: (row) => <SlangReviewEditor candidate={row} onSave={(slangDetails) => void runControl({ action: 'slangUpdate', slangId: row.id, slangDetails })} /> }} />
      </Card>}
      </>}
      <Modal open={Boolean(approvalDraft)} title={`${tr('编辑工具参数')} · ${approvalDraft?.tool ?? ''}`} width={720}
        okText={tr('保存参数')} cancelText={tr('取消')} confirmLoading={busy}
        onOk={() => void saveApprovalDraft()} onCancel={() => setApprovalDraft(null)}>
        <Alert type="warning" showIcon message={tr('仅修改待审批调用的参数，不会直接执行工具')}
          description={tr('保存后仍需点击“批准”才会执行。参数必须为 JSON 对象，且不能包含密钥。')} />
        <Input.TextArea className="approval-json-editor" aria-label={tr('工具参数 JSON')} rows={14} spellCheck={false}
          value={approvalDraft?.arguments ?? ''} onChange={(event) => setApprovalDraft((current) => current ? { ...current, arguments: event.target.value } : current)} />
      </Modal>
    </>}
  </section>;
}

function PolicySelectCard({ type, name, required = false, policies, value, options, detail, href }: {
  type: PolicyType; name: string; required?: boolean; policies: PolicyRecord[]; value?: string;
  options: Array<{ label: string; value: string; disabled: boolean }>; detail: string; href: string;
}) {
  const { tr } = useI18n();
  const policy = policies.find((item) => item.id === value && item.type === type);
  return <div className={`policy-select-row${required ? ' is-required' : ''}${value && !policy?.enabled ? ' is-invalid' : ''}`}>
    <div className="policy-select-head"><strong>{tr(policyTypeNames[type])}</strong><Tag color={required ? 'processing' : 'default'}>{required ? tr('必选') : tr('可选')}</Tag></div>
    <Form.Item name={name} className="policy-select-control" rules={[{ validator: async (_, selected: string | undefined) => {
      if (required && !selected) throw new Error(tr('请选择可用策略'));
      if (selected && !policies.some((item) => item.id === selected && item.type === type && item.enabled)) throw new Error(tr('原策略不可用，请重新选择'));
    } }]}>
      <Select aria-label={tr('所选策略')} allowClear={!required} placeholder={required ? tr('请选择可用策略') : tr('关闭 / 不选择')} options={options} />
    </Form.Item>
    <div className="policy-select-meta">
      <p className="policy-select-detail">{detail}</p>
      {value && policy && !policy.enabled && <p className="policy-select-warning">{tr('原策略已停用，请重新选择可用策略。')}</p>}
      {value && !policy && <p className="policy-select-warning">{tr('原策略已不存在，请重新选择。')}</p>}
      <a href={href} target="_blank" rel="noopener noreferrer">{tr('编辑')} <ArrowRightOutlined /></a>
    </div>
  </div>;
}

function GroupsPage({ groups, accounts, providers, policies, tools, libraries, onRefresh, onError }: {
  groups: GroupRecord[]; accounts: BotAccountRecord[]; providers: ProviderRecord[]; policies: PolicyRecord[]; tools: LibraryRecord[]; libraries: LibraryData; onRefresh: () => void; onError: (error: unknown) => void;
}) {
  const { tr, language } = useI18n();
  const drawer = useDrawer();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const editing = groups.find((item) => item.id === drawer.editingId);
  const selectedAccountId = (Form.useWatch('accountId', { form, preserve: true }) as string | undefined) ?? editing?.accountId;
  const conversationType = (Form.useWatch('conversationType', { form, preserve: true }) as GroupRecord['conversationType']) ?? editing?.conversationType ?? 'group';
  const definition = pluginDefinition(CHATBOT_PLUGIN_TYPE);
  // 私聊白名单只对私聊有意义；群聊的可达范围就是上面的群 ID 列表。
  const visibleConversationFields = conversationFields(definition?.type).filter((field) => field.key !== 'bridge_allowed_private' || conversationType === 'private');
  const basicConfigFields = visibleConversationFields.filter((field) => field.placement === 'basic');
  const advancedConfigFields = visibleConversationFields.filter((field) => field.placement === 'advanced');
  const otherConfigFields = visibleConversationFields.filter((field) => !field.placement && !field.hidden && field.key !== 'agent_show_reasoning');
  const identityPolicyId = Form.useWatch('identityPolicyId', { form, preserve: true }) as string | undefined;
  const identityPolicy = policies.find((item) => item.type === 'identity' && item.id === identityPolicyId && item.enabled);
  const overrideProviderId = Form.useWatch('providerId', { form, preserve: true }) as string | undefined;
  const overrideModel = Form.useWatch('model', { form, preserve: true }) as string | undefined;
  const provider = providers.find((item) => item.id === (overrideProviderId || identityPolicy?.providerId));
  const dialogPolicyId = Form.useWatch('dialogPolicyId', { form, preserve: true }) as string | undefined;
  const voicePolicyId = Form.useWatch('voicePolicyId', { form, preserve: true }) as string | undefined;
  const inheritedVoicePolicyId = identityPolicy?.voicePolicyId ?? '';
  const inheritedVoicePolicy = policies.find((item) => item.id === inheritedVoicePolicyId && item.type === 'voice' && item.enabled);
  const memoryPolicyId = Form.useWatch('memoryPolicyId', { form, preserve: true }) as string | undefined;
  const costPolicyId = Form.useWatch('costPolicyId', { form, preserve: true }) as string | undefined;
  const approvalMode = Form.useWatch('toolApprovalMode', { form, preserve: true }) as GroupRecord['toolApprovalMode'];
  const whitelistEnabled = Boolean(Form.useWatch('whitelistEnabled', { form, preserve: true }));
  const watchedConfig = Form.useWatch('config', { form, preserve: true }) as JsonObject | undefined;
  const understandingProviderId = Form.useWatch(['config', 'media_understanding_provider_id'], { form, preserve: true }) as string | undefined;
  const understandingProvider = providers.find((item) => item.id === understandingProviderId);
  const identityPolicies = policies.filter((item) => item.type === 'identity' && item.enabled);
  const defaultPolicyFor = (type: PolicyType) => policies.find((item) => item.id === `default-${type}` && item.enabled)
    ?? policies.find((item) => item.type === type && item.enabled && item.name.includes('默认'));
  const availableTools = identityPolicy?.toolIds ?? [];
  const advancedSummary = [
    watchedConfig?.timezone ? String(watchedConfig.timezone) : '',
    watchedConfig?.bridge_reserved_prompt || watchedConfig?.bridge_reserved2_prompt ? tr('预留模式提示') : '',
  ].filter(Boolean).join(' · ') || tr('未启用额外设置');
  useEffect(() => {
    if (!drawer.open) return;
    form.resetFields();
    form.setFieldsValue({
      accountId: editing?.accountId,
      externalIds: editing ? conversationIdList(editing.externalId) : [''],
      conversationType: editing?.conversationType ?? 'group',
      name: editing?.name ?? '', enabled: editing?.enabled ?? true,
      dialogPolicyId: editing?.dialogPolicyId || (!editing ? defaultPolicyFor('dialog')?.id : undefined),
      voicePolicyId: editing?.voicePolicyId || (!editing ? defaultPolicyFor('voice')?.id : undefined),
      identityPolicyId: editing?.identityPolicyId || (!editing ? defaultPolicyFor('identity')?.id : undefined),
      memoryPolicyId: editing?.memoryPolicyId || (!editing ? defaultPolicyFor('memory')?.id : undefined),
      costPolicyId: editing?.costPolicyId || (!editing ? defaultPolicyFor('cost')?.id : undefined),
      toolApprovalMode: editing?.toolApprovalMode ?? 'per-tool', toolApprovalRules: editing?.toolApprovalRules ?? {},
      providerId: editing?.providerId || undefined, model: editing?.model || undefined,
      systemPrompt: editing?.systemPrompt ?? '',
      nonMentionReplyRate: editing?.nonMentionReplyRate ?? DEFAULT_NON_MENTION_REPLY_RATE,
      whitelistEnabled: editing?.whitelistEnabled ?? false,
      whitelistText: editing?.whitelistUserIds.join('\n') ?? '',
      skillIds: editing?.skillIds ?? [], mcpIds: editing?.mcpIds ?? [], ruleIds: editing?.ruleIds ?? [],
      config: {
        ...editableFieldValues(conversationFields(CHATBOT_PLUGIN_TYPE), editing?.config),
        media_understanding_provider_id: String(editing?.config?.media_understanding_provider_id ?? ''),
        media_understanding_model: String(editing?.config?.media_understanding_model ?? ''),
        media_understanding_mode: String(editing?.config?.media_understanding_mode ?? 'fallback'),
        media_understanding_protocol: String(editing?.config?.media_understanding_protocol ?? 'auto'),
      },
    });
  }, [drawer.open, editing, form]);
  const save = async (values: Record<string, unknown>) => {
    setSaving(true);
    try {
      const userIds = typeof values.whitelistText === 'string' ? values.whitelistText.split(/[\s,，]+/).map((value) => value.trim()).filter(Boolean) : values.whitelistUserIds as string[] ?? [];
      const externalIds = conversationIdList(values.externalIds);
      if (values.toolApprovalMode === 'all-allow' && !window.confirm(tr('全部允许将免除本群已授权工具的审批。确认承担调用风险并保存？'))) return;
      if (Boolean(values.providerId) !== Boolean(values.model)) throw new Error(tr('供应商与模型覆盖必须同时填写或同时留空'));
      await api.saveGroup({
        accountId: String(values.accountId), externalId: externalIds.join(','), name: String(values.name ?? ''),
        conversationType: values.conversationType as GroupRecord['conversationType'],
        config: {
          ...normalizeFieldValues(visibleConversationFields, values.config as JsonObject),
          media_understanding_provider_id: String((values.config as JsonObject | undefined)?.media_understanding_provider_id ?? ''),
          media_understanding_model: String((values.config as JsonObject | undefined)?.media_understanding_model ?? ''),
          media_understanding_mode: String((values.config as JsonObject | undefined)?.media_understanding_mode ?? 'fallback'),
          media_understanding_protocol: String((values.config as JsonObject | undefined)?.media_understanding_protocol ?? 'auto'),
        },
        dialogPolicyId: String(values.dialogPolicyId ?? ''), voicePolicyId: String(values.voicePolicyId ?? ''), identityPolicyId: String(values.identityPolicyId ?? ''),
        memoryPolicyId: String(values.memoryPolicyId ?? ''), costPolicyId: String(values.costPolicyId ?? ''),
        toolApprovalMode: (values.toolApprovalMode as GroupRecord['toolApprovalMode']) ?? 'per-tool',
        toolApprovalRules: Object.fromEntries(Object.entries((values.toolApprovalRules ?? {}) as Record<string, string>).filter(([id, rule]) => availableTools.includes(id) && ['disabled', 'approve', 'allow'].includes(rule))) as GroupRecord['toolApprovalRules'],
        enabled: Boolean(values.enabled), providerId: String(values.providerId ?? ''), model: String(values.model ?? ''),
        systemPrompt: String(values.systemPrompt ?? ''),
        nonMentionReplyRate: Number(values.nonMentionReplyRate ?? DEFAULT_NON_MENTION_REPLY_RATE),
        whitelistEnabled: Boolean(values.whitelistEnabled), whitelistUserIds: userIds,
        skillIds: (values.skillIds as string[] | undefined) ?? [],
        mcpIds: (values.mcpIds as string[] | undefined) ?? [],
        ruleIds: (values.ruleIds as string[] | undefined) ?? [],
      }, editing?.id);
      drawer.close(); onRefresh();
    } catch (reason) { onError(reason); }
    finally { setSaving(false); }
  };
  const columns: TableColumnsType<GroupRecord> = [
    { title: tr('群聊'), dataIndex: 'name', key: 'name', render: (name: string, row) => {
      const ids = conversationIdList(row.externalId);
      return <div className="table-identity"><span className="identity-icon"><TeamOutlined /></span><span><strong>{name || ids[0] || row.id}</strong>{Boolean(row.migrationRequired?.length) && <Tag color="warning">{tr('旧费用配置待迁移')}</Tag>}<small>{ids[0] ?? ''}{ids.length > 1 ? ` +${ids.length - 1}` : ''} / {row.id}</small></span></div>;
    } },
    { title: tr('会话类型'), dataIndex: 'conversationType', key: 'conversationType', render: (value: string) => <Tag>{value === 'private' ? tr('私聊') : tr('群聊')}</Tag> },
    { title: tr('账号'), dataIndex: 'accountId', key: 'accountId', render: (id: string) => accounts.find((item) => item.id === id)?.name ?? id },
    { title: tr('模型'), dataIndex: 'model', key: 'model', render: (model: string, row) => {
      const identity = policies.find((item) => item.type === 'identity' && item.id === row.identityPolicyId);
      const resolved = row.effective?.model ?? (model || identity?.model || '');
      const effectiveProviderId = row.effective?.providerId ?? (row.providerId || identity?.providerId);
      return <span className="model-cell">{resolved || tr('未配置')}<small>{providers.find((item) => item.id === effectiveProviderId)?.name ?? ''}</small></span>;
    } },
    { title: tr('策略'), key: 'policies', render: (_, row) => {
      const identity = policies.find((item) => item.type === 'identity' && item.id === row.identityPolicyId);
      const names = [
        policyName(policies, 'identity', row.identityPolicyId),
        policyName(policies, 'dialog', row.dialogPolicyId),
        policyName(policies, 'voice', row.voicePolicyId || identity?.voicePolicyId || ''),
        policyName(policies, 'cost', row.costPolicyId),
        policyName(policies, 'memory', row.memoryPolicyId),
      ].filter(Boolean);
      return names.length ? <div className="model-tags">{names.map((name) => <Tag key={name}>{name}</Tag>)}</div> : <span className="muted">{tr('未选择')}</span>;
    } },
    { title: tr('非 @ 回复率'), dataIndex: 'nonMentionReplyRate', key: 'nonMentionReplyRate', render: (value: number) => <span className="table-mono">{((value ?? DEFAULT_NON_MENTION_REPLY_RATE) * 100).toFixed(0)}%</span> },
    { title: tr('白名单'), dataIndex: 'whitelistEnabled', key: 'whitelistEnabled', render: (enabled: boolean, row) => <span>{enabled ? `${tr('启用')} / ${row.whitelistUserIds.length}` : tr('未启用')}</span> },
    { title: tr('状态'), dataIndex: 'enabled', key: 'enabled', render: (enabled: boolean) => <StatusTag enabled={enabled} /> },
    { title: '', key: 'actions', align: 'right', render: (_, row) => <Space><Tooltip title={tr('编辑')}><Button aria-label={`${tr('编辑')} ${row.name || row.externalId}`} size="small" icon={<EditOutlined />} onClick={() => drawer.edit(row.id)} /></Tooltip><Switch checked={row.enabled} aria-label={`${row.name} ${tr('启用状态')}`} onChange={(enabled) => void api.saveGroup({ ...row, enabled }, row.id).then(onRefresh).catch(onError)} /><Popconfirm title={`${tr('删除')}“${row.name || row.externalId}”？`} okText={tr('删除')} cancelText={tr('取消')} onConfirm={() => void api.deleteGroup(row.id).then(onRefresh).catch(onError)}><Button aria-label={tr('删除')} danger size="small" icon={<DeleteOutlined />} /></Popconfirm></Space> },
  ];
  const policyOptions = (type: PolicyType) => policies.filter((item) => item.type === type).map((item) => ({ label: `${item.name}${item.enabled ? '' : ` · ${tr('已停用')}`}`, value: item.id, disabled: !item.enabled }));
  const libraryOptions = (kind: LibraryKind) => libraries[kind].map((item) => ({ label: `${item.name}${item.enabled ? '' : ` · ${tr('已停用')}`}`, value: item.id, disabled: !item.enabled }));
  return <section className="data-page"><PageToolbar count={groups.length} noun="CONVERSATIONS" action={tr('新增群聊')} onCreate={() => drawer.edit()} />
    {groups.length ? <Table<GroupRecord> rowKey="id" columns={columns} dataSource={groups} pagination={{ pageSize: 10, showSizeChanger: false }} scroll={{ x: 1050 }} className="data-table" /> : <EmptyTable title={tr('还没有绑定的群聊或私聊')} description={tr('先配置可用的身份与对话策略，再绑定平台账号和会话 OpenID。')} onCreate={() => drawer.edit()} action={tr('新增群聊')} />}
    <Drawer title={<DrawerTitle label="CONVERSATION BINDING" title={editing ? tr('编辑群聊') : tr('新增群聊')} />} width={960} open={drawer.open} onClose={drawer.close} destroyOnClose footer={<div className="drawer-footer"><Button onClick={drawer.close}>{tr('取消')}</Button><Button type="primary" loading={saving} onClick={() => form.submit()}>{tr('保存策略')}</Button></div>}>
      <Form form={form} layout="vertical" requiredMark={false} onFinish={save}>
        {Boolean(editing?.migrationRequired?.length) && <Alert type="warning" showIcon message={tr('旧费用配置待迁移')} description={tr('旧群的单价或预算不能静默归零。旧单价需先迁到模型价格；旧限额需明确选择费用策略，再保存此群。')} />}
        <p className="form-note form-intro-note">{tr('先绑定账号与会话，再选身份和对话策略。语音、费用、记忆可选；群里仅保存群独有设置。')}</p>
        <div className="form-section-heading"><span>01 / {tr('基本信息')}</span><small>{tr('必填')}</small></div>
        <div className="form-grid two-cols">
          <Form.Item name="accountId" label={tr('机器人账号')} rules={[{ required: true, message: tr('请选择机器人账号') }]}><Select disabled={Boolean(editing)} placeholder={tr('选择账号')} options={accounts.map((item) => ({ label: `${item.name} · ${chatProtocolLabel(item.protocol, language, CHATBOT_PLUGIN_TYPE)}`, value: item.id }))} onChange={(accountId: string) => {
            form.setFieldValue('config', editableFieldValues(conversationFields(CHATBOT_PLUGIN_TYPE), accountId === editing?.accountId ? editing.config : {}));
          }} /></Form.Item>
          <Form.Item name="conversationType" label={tr('会话类型')} extra={tr('群聊绑定群 openid；私聊绑定用户 openid。')}><Select disabled={Boolean(editing)} options={[{ value: 'group', label: tr('群聊') }, { value: 'private', label: tr('私聊') }]} /></Form.Item>
        </div>
        <Form.Item label={conversationType === 'private' ? tr('允许的用户 openid') : tr('允许的群 ID')} required extra={tr('一条策略可服务多个会话；每个会话的历史、记忆与语音状态仍分别保存。')}>
          <Form.List name="externalIds" rules={[{ validator: async (_, value: string[] | undefined) => {
            if (!Array.isArray(value) || !value.some((item) => String(item ?? '').trim())) throw new Error(tr('请至少填写一个 openid'));
          } }]}>
            {(fields, { add, remove }, { errors }) => <div className="id-list">
              {fields.map(({ key, name, ...restField }) => <div className="id-list-row" key={key}>
                <Form.Item {...restField} name={name} rules={[{ required: true, whitespace: true, message: tr('请输入 openid') }]}>
                  <Input placeholder={conversationType === 'private' ? 'user-openid' : 'group-openid'} />
                </Form.Item>
                <Button type="text" danger aria-label={tr('移除')} icon={<MinusCircleOutlined />} disabled={fields.length <= 1} onClick={() => remove(name)} />
              </div>)}
              <Button type="dashed" block icon={<PlusOutlined />} onClick={() => add('')}>{conversationType === 'private' ? tr('添加用户 openid') : tr('添加群 ID')}</Button>
              <Form.ErrorList errors={errors} />
            </div>}
          </Form.List>
        </Form.Item>
        {selectedAccountId && basicConfigFields.length > 0 && <div className="form-grid two-cols">{basicConfigFields.map((field) => <PluginField key={field.key} field={field} path={['config', field.key]} editing={Boolean(editing)} />)}</div>}
        <div className="group-name-row">
          <Form.Item name="name" label={tr('群聊名称')} className="form-item-inline"><Input placeholder={tr('可选的群聊备注名称')} /></Form.Item>
          <Form.Item name="enabled" label={tr('启用此群聊策略')} valuePropName="checked" className="form-item-inline"><Switch checkedChildren={tr('启用')} unCheckedChildren={tr('停用')} /></Form.Item>
        </div>
        {editing && <p className="form-note">{tr('账号与会话类型创建后不可变更；会话 ID 可随时增减。')}</p>}
        <div className="form-section-heading"><span>02 / {tr('核心策略')}</span><small>{tr('身份与对话必选')}</small></div>
        {!identityPolicies.length && <Alert type="warning" showIcon message={tr('还没有可用的身份策略')} description={tr('先到策略管理创建身份策略，不能通过群内模型覆盖代替。')} action={<Button size="small" href="#/admin/identities">{tr('去创建')}</Button>} />}
        {!policies.some((item) => item.type === 'dialog' && item.enabled) && <Alert type="warning" showIcon message={tr('还没有可用的对话策略')} action={<Button size="small" href="#/admin/dialogs">{tr('去创建')}</Button>} />}
        <div className="policy-select-list">
          <PolicySelectCard type="identity" name="identityPolicyId" required policies={policies} value={identityPolicyId} options={policyOptions('identity')} detail={identityPolicy ? `${providers.find((item) => item.id === identityPolicy.providerId)?.name ?? tr('未配置')} · ${identityPolicy.model || tr('未配置')}` : tr('选择后显示模型来源')} href="#/admin/identities" />
          <PolicySelectCard type="dialog" name="dialogPolicyId" required policies={policies} value={dialogPolicyId} options={policyOptions('dialog')} detail={policies.find((item) => item.id === dialogPolicyId)?.config.agent_max_rounds !== undefined ? `${tr('工具调用轮数上限')}：${policies.find((item) => item.id === dialogPolicyId)?.config.agent_max_rounds}` : tr('选择后显示回复方式')} href="#/admin/dialogs" />
          <PolicySelectCard type="voice" name="voicePolicyId" policies={policies} value={voicePolicyId} options={policyOptions('voice')} detail={voicePolicyId ? String(policies.find((item) => item.id === voicePolicyId)?.config.voice_model || tr('未配置语音模型')) : inheritedVoicePolicy ? `${tr('继承身份策略')}：${inheritedVoicePolicy.name}` : tr('关闭，不会调用语音合成')} href="#/admin/voices" />
          <PolicySelectCard type="cost" name="costPolicyId" policies={policies} value={costPolicyId} options={policyOptions('cost')} detail={costPolicyId ? tr('预算来自费用策略') : tr('未选：不限额；注意可能产生费用')} href="#/admin/budgets" />
          <PolicySelectCard type="memory" name="memoryPolicyId" policies={policies} value={memoryPolicyId} options={policyOptions('memory')} detail={memoryPolicyId ? policies.find((item) => item.id === memoryPolicyId)?.config.memory_enabled === false ? tr('所选策略已关闭会话记忆') : tr('记忆模式来自所选策略') : tr('未选：关闭会话记忆')} href="#/admin/memory-policies" />
        </div>
        {selectedAccountId && otherConfigFields.length > 0 && <CompactSchemaFields fields={otherConfigFields} path="config" editing={Boolean(editing)} columns={3} note={tr('生图与视频需先在「调用工具」中启用，并在身份策略授权；费用仍受本群所选费用策略约束。')} />}
        <div className="form-section-heading"><span>{tr('媒体理解')}</span><small>{tr('图片 / 音频 / 视频转写')}</small></div>
        <div className="form-grid three-cols">
          <Form.Item name={['config', 'media_understanding_provider_id']} label={tr('理解供应商')} extra={tr('留空则只按当前对话模型的媒体能力处理。')}>
            <Select allowClear placeholder={tr('跟随对话模型')} options={enabledProviders(providers, 'text').map((item) => ({ value: item.id, label: item.name }))}
              onChange={() => form.setFieldValue(['config', 'media_understanding_model'], undefined)} />
          </Form.Item>
          <Form.Item name={['config', 'media_understanding_model']} label={tr('理解模型')} extra={tr('Gemini 模型可直接读取音频和视频。')}>
            <Select allowClear showSearch placeholder={tr('选择或输入模型')} options={(understandingProvider?.models ?? []).map((model) => ({ value: model, label: model }))} />
          </Form.Item>
          <Form.Item name={['config', 'media_understanding_mode']} label={tr('理解模式')} extra={tr('always 会把所有附件先转写成文字。')}>
            <Select options={[{ value: 'fallback', label: tr('仅模型不支持时') }, { value: 'always', label: tr('始终先转写') }, { value: 'off', label: tr('关闭') }]} />
          </Form.Item>
        </div>
        {understandingProviderId && !understandingProvider && <p className="form-note form-note-warning">{tr('所选理解供应商已停用或不存在。')}</p>}
        <div className="form-section-heading"><span>03 / {tr('群聊能力追加')}</span><small>{tr('可选，叠加在身份策略之上')}</small></div>
        <p className="form-note">{tr('身份策略已有的 Skills、MCP 与 Rules 会保留；这里只增加此群额外的能力，不会移除身份授权。')}</p>
        <div className="form-grid three-cols">
          <Form.Item name="skillIds" label="Skills"><Select mode="multiple" allowClear placeholder={tr('追加 Skills')} options={libraryOptions('skills')} /></Form.Item>
          <Form.Item name="mcpIds" label="MCP"><Select mode="multiple" allowClear placeholder={tr('追加 MCP 服务')} options={libraryOptions('mcps')} /></Form.Item>
          <Form.Item name="ruleIds" label="Rules"><Select mode="multiple" allowClear placeholder={tr('追加规则集')} options={libraryOptions('rules')} /></Form.Item>
        </div>
        <div className="form-section-heading"><span>04 / {tr('仅此群的差异')}</span><small>{tr('可选覆盖')}</small></div>
        <div className="form-grid two-cols">
          <Form.Item name="providerId" label={tr('AI供应商覆盖')} extra={tr('供应商与模型必须成组覆盖；两项留空继承身份策略。')}><Select allowClear placeholder={tr('继承身份策略')} options={enabledProviders(providers, 'text').map((item) => ({ label: item.name, value: item.id }))} /></Form.Item>
          <Form.Item name="model" label={tr('模型覆盖')}><AutoComplete options={provider?.models.map((model) => ({ label: model, value: model })) ?? []} placeholder={tr('继承身份策略或输入模型 ID')} filterOption /></Form.Item>
        </div>
        <Form.Item name="systemPrompt" label={tr('群专属追加规则')} extra={tr('只追加在身份基础规则之后；人设仅在身份策略编辑，/role 激活时优先使用角色卡。')}><Input.TextArea rows={3} placeholder={tr('此群独有的行为要求；留空使用身份基础规则')} /></Form.Item>
        <div className="form-grid two-cols">
          <Form.Item name="nonMentionReplyRate" label={tr('未 @ 回复概率')} extra={tr('0 表示仅在被 @ 时回复；1 表示每条消息参与判定。')}><InputNumber className="full-width" min={0} max={1} step={0.01} precision={2} /></Form.Item>
          <Form.Item name="whitelistEnabled" label={tr('启用用户白名单')} valuePropName="checked"><Switch checkedChildren={tr('启用')} unCheckedChildren={tr('停用')} /></Form.Item>
        </div>
        {whitelistEnabled && <Form.Item name="whitelistText" label={tr('允许的用户 ID')} extra={tr('空格或逗号分隔；白名单关闭时不生效。')}><Input.TextArea rows={2} placeholder="user-id-1, user-id-2" /></Form.Item>}
        <div className="form-section-heading"><span>{tr('工具审批')}</span><small>{tr('只能约束身份已授权的工具')}</small></div>
        <Form.Item name="toolApprovalMode" label={tr('审批模式')}><Select options={[{ value: 'per-tool', label: tr('逐工具设置') }, { value: 'all-approve', label: tr('全部需要审批') }, { value: 'all-allow', label: tr('全部允许（高风险）') }]} /></Form.Item>
        {approvalMode === 'all-allow' && <Alert type="warning" showIcon message={tr('全部允许会跳过此群已授权工具的人工审批，保存时必须再次确认。')} />}
        {approvalMode === 'per-tool' && (availableTools.length ? <div className="tool-approval-list">{availableTools.map((id) => <Form.Item key={id} name={['toolApprovalRules', id]} label={tools.find((item) => item.id === id)?.name ?? id}><Select options={[{ value: 'approve', label: tr('需要审批') }, { value: 'allow', label: tr('允许') }, { value: 'disabled', label: tr('禁用') }]} placeholder={tr('按身份策略默认规则')} allowClear /></Form.Item>)}</div> : <p className="form-note">{tr('当前身份策略未授权工具，无法在群内增加工具。')}</p>)}
        <div className="form-section-heading"><span>{tr('思考内容')}</span><small>{tr('仅影响本群')}</small></div>
        <div className="inline-setting">
          <div className="inline-setting-copy"><strong>{tr('输出思考内容')}</strong><small>{tr('开启后，模型返回的思考内容会以「思考过程」单独发送；部分模型不返回思考内容。会话管理里也会保留最近一次思考与工具调用。')}</small></div>
          <Form.Item name={['config', 'agent_show_reasoning']} valuePropName="checked" noStyle><Switch aria-label={tr('输出思考内容')} checkedChildren={tr('开启')} unCheckedChildren={tr('关闭')} /></Form.Item>
        </div>
        <div className="effective-summary" aria-live="polite">
          <section>
            <strong>{tr('已保存的服务端生效值')}</strong>
            {editing?.effective ? <>
              <div className="summary-line"><span>{tr('模型')}</span><span>{providers.find((item) => item.id === editing.effective?.providerId)?.name ?? (editing.effective.providerId || tr('未配置'))} / {editing.effective.model || tr('未配置')} · {editing.providerId ? tr('本群覆盖') : tr('身份策略')}</span></div>
              <div className="summary-line"><span>{tr('人设')}</span><span>{editing.effective.persona ? tr('身份策略默认人设（会话 /role 可覆盖）') : tr('未配置')} · {tr('合并后规则')}：{editing.effective.systemPrompt ? editing.systemPrompt ? tr('身份策略 + 本群追加') : tr('身份策略') : tr('未设置')}</span></div>
              <div className="summary-line"><span>{tr('费用')}</span><span>{tr('每日限额')} ${editing.effective.dailyCostLimit} / {tr('每月限额')} ${editing.effective.monthlyCostLimit} / {tr('总限额')} ${editing.effective.totalCostLimit} · {editing.costPolicyId ? tr('费用策略') : tr('不限额')}</span></div>
            </> : <p className="muted">{tr('尚未保存')}</p>}
          </section>
          <section>
            <strong>{tr('当前表单选择（保存后才生效）')}</strong>
            <div className="summary-line"><span>{tr('人设 / 模型')}</span><span>{identityPolicy?.name ?? tr('未选择身份策略')} · {overrideModel && overrideProviderId ? `${provider?.name ?? overrideProviderId} / ${overrideModel} (${tr('本群覆盖')})` : `${providers.find((item) => item.id === identityPolicy?.providerId)?.name ?? tr('未配置')} / ${identityPolicy?.model || tr('未配置')} (${tr('身份策略')})`}</span></div>
            <div className="summary-line"><span>{tr('对话 / 语音')}</span><span>{policyName(policies, 'dialog', dialogPolicyId) || tr('未选择')} · {policyName(policies, 'voice', voicePolicyId || inheritedVoicePolicyId) || tr('关闭')}</span></div>
            <div className="summary-line"><span>{tr('费用 / 记忆')}</span><span>{policyName(policies, 'cost', costPolicyId) || tr('不限额')} · {policyName(policies, 'memory', memoryPolicyId) || tr('关闭')}</span></div>
          </section>
        </div>
        <div className="form-section-heading"><span>05 / {tr('高级选项')}</span><small>{tr('按需展开')}</small></div>
        <Collapse className="policy-overrides advanced-settings" size="small" items={[{ key: 'advanced', label: tr('时区与预留模式参数'), extra: <span className="policy-overrides-summary">{advancedSummary}</span>, children: <>
          {selectedAccountId && advancedConfigFields.length > 0 && <SchemaFields fields={advancedConfigFields} path="config" editing={Boolean(editing)} />}
        </> }]} />
      </Form>
    </Drawer>
  </section>;
}

function ProjectMemoriesPanel({ data, accounts, onRefresh, onError }: { data: ProjectMemoryRecord[]; accounts: BotAccountRecord[]; onRefresh: () => void; onError: (error: unknown) => void }) {
  const { tr, language } = useI18n();
  const drawer = useDrawer();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  const editing = data.find((item) => item.id === drawer.editingId);
  const visible = data.filter((item) => !query || `${item.name} ${item.title} ${item.desc} ${item.content}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  useEffect(() => {
    if (!drawer.open) return;
    form.resetFields();
    form.setFieldsValue({ accountId: editing?.accountId ?? accounts[0]?.id, type: editing?.type ?? 'project', name: editing?.name ?? '', title: editing?.title ?? '', desc: editing?.desc ?? '', content: editing?.content ?? '', time: editing?.time ?? new Date().toISOString() });
  }, [drawer.open, editing, accounts, form]);
  const save = async (values: { accountId: string; type: MemoryType; name: string; title: string; desc?: string; content: string; time: string }) => {
    setSaving(true);
    try {
      await api.saveProjectMemory({ accountId: values.accountId, type: values.type, name: values.name, title: values.title, desc: values.desc ?? '', content: values.content, time: values.time }, editing?.id);
      drawer.close(); onRefresh();
    } catch (reason) { onError(reason); }
    finally { setSaving(false); }
  };
  const columns: TableColumnsType<ProjectMemoryRecord> = [
    { title: tr('项目记忆'), dataIndex: 'title', key: 'title', render: (title: string, row) => <div className="table-identity"><span className="identity-icon"><DatabaseOutlined /></span><span><strong>{title}</strong><small>{accounts.find((account) => account.id === row.accountId)?.name ?? row.accountId} · {row.name}</small></span></div> },
    { title: tr('类型'), dataIndex: 'type', key: 'type', render: (value: MemoryType) => tr(({ user: '用户偏好', feedback: '反馈', project: '项目', reference: '参考资料' } as Record<MemoryType, string>)[value]) },
    { title: tr('说明'), dataIndex: 'desc', key: 'desc', ellipsis: true },
    { title: tr('更新时间'), dataIndex: 'time', key: 'time', render: (value: string) => prettyDate(value, language) },
    { title: '', key: 'actions', render: (_, row) => <Space><Button size="small" icon={<EditOutlined />} aria-label={`${tr('编辑')} ${row.name}`} onClick={() => drawer.edit(row.id)} /><Popconfirm title={`${tr('删除')}“${row.title}”？`} okText={tr('删除')} cancelText={tr('返回')} onConfirm={() => void api.deleteProjectMemory(row.accountId, row.id).then(onRefresh).catch(onError)}><Button size="small" danger icon={<DeleteOutlined />} /></Popconfirm></Space> },
  ];
  return <div className="tab-panel"><PageToolbar count={visible.length} noun="PROJECT MEMORIES" action={tr('新增记忆')} onCreate={() => drawer.edit()} />
    <Input allowClear value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tr('搜索记忆名称、标题或正文')} aria-label={tr('搜索记忆')} className="memory-search" />
    {visible.length ? <Table<ProjectMemoryRecord> rowKey="id" dataSource={visible} columns={columns} pagination={{ pageSize: 8, showSizeChanger: false }} scroll={{ x: 850 }} className="data-table" expandable={{ expandedRowRender: (row) => <div className="log-details"><h3>{tr('项目记忆内容')}</h3><DetailValue value={row.content} /></div> }} /> : <EmptyTable title={tr('还没有项目记忆')} description={tr('按账号存储可由所选会话检索的共享记忆。')} onCreate={() => drawer.edit()} action={tr('新增记忆')} />}
    <Drawer title={<DrawerTitle label="PROJECT MEMORY" title={editing ? tr('编辑记忆') : tr('新增记忆')} />} open={drawer.open} onClose={drawer.close} destroyOnClose footer={<div className="drawer-footer"><Button onClick={drawer.close}>{tr('返回')}</Button><Button type="primary" loading={saving} onClick={() => form.submit()}>{tr('保存')}</Button></div>}>
      <Form form={form} layout="vertical" requiredMark={false} onFinish={save}>
        <Form.Item name="accountId" label={tr('所属账号')} rules={[{ required: true, message: tr('请选择账号') }]}><Select disabled={Boolean(editing)} options={accounts.map((item) => ({ value: item.id, label: item.name }))} /></Form.Item>
        <Form.Item name="type" label={tr('类型')} rules={[{ required: true }]}><Select options={[{ value: 'user', label: tr('用户偏好') }, { value: 'feedback', label: tr('反馈') }, { value: 'project', label: tr('项目') }, { value: 'reference', label: tr('参考资料') }]} /></Form.Item>
        <Form.Item name="name" label={tr('记忆名称')} rules={[{ required: true, message: tr('请输入名称') }]}><Input maxLength={64} /></Form.Item>
        <Form.Item name="title" label={tr('标题')} rules={[{ required: true, message: tr('请输入标题') }]}><Input maxLength={120} /></Form.Item>
        <Form.Item name="desc" label={tr('说明')}><Input.TextArea rows={2} maxLength={500} /></Form.Item>
        <Form.Item name="content" label={tr('记忆内容')} rules={[{ required: true, message: tr('请输入内容') }]}><Input.TextArea rows={8} showCount maxLength={20000} /></Form.Item>
        <Form.Item name="time" label={tr('记录时间')} rules={[{ required: true }]}><Input /></Form.Item>
      </Form>
    </Drawer>
  </div>;
}

function policySummary(type: PolicyType, policy: PolicyRecord, providers: ProviderRecord[]): string {
  const config = policy.config ?? {};
  const value = (key: string, fallback: string) => (typeof config[key] === 'string' ? config[key] as string : fallback);
  const count = (key: string, fallback: number) => (typeof config[key] === 'number' ? config[key] as number : fallback);
  if (type === 'dialog') {
    return [config.agent_stream === true ? 'stream' : 'buffered', `${count('agent_max_rounds', 5)} rounds`, `${count('agent_max_output_tokens', 4096)} tok`, `T ${count('agent_temperature', 0.7)}`].join(' · ');
  }
  if (type === 'voice') {
    const speechProvider = providers.find((item) => item.id === policy.providerId);
    return [value('voice_model', '—'), speechProvider?.name ?? '', value('voice_protocol', 'auto'), value('voice_id', 'default'), `${count('voice_speed', 1)}x`, `${count('voice_max_text_chars', 500)} chars`].filter(Boolean).join(' · ');
  }
  if (type === 'cost') return `USD · daily $${count('dailyCostLimit', 0)} · monthly $${count('monthlyCostLimit', 0)} · total $${count('totalCostLimit', 0)}`;
  if (type === 'memory') return [value('memoryMode', 'manual'), `${count('maxEntries', 100)} items`, `${count('retentionDays', 7)} days`, value('memoryContextLength', '32K')].join(' · ');
  const provider = providers.find((item) => item.id === policy.providerId);
  return [policy.model || '—', provider?.name ?? '', policy.reasoningEffort && policy.reasoningEffort !== 'default' ? policy.reasoningEffort : 'model default',
    `Skills ${policy.skillIds?.length ?? 0} / MCP ${policy.mcpIds?.length ?? 0} / Rules ${policy.ruleIds?.length ?? 0}`].filter(Boolean).join(' · ');
}

function PolicyPanel({ type, data, providers, libraries, tools = [], onRefresh, onError }: {
  type: PolicyType; data: PolicyRecord[]; providers: ProviderRecord[]; libraries: LibraryData; tools?: LibraryRecord[]; onRefresh: () => void; onError: (error: unknown) => void;
}) {
  const { language, tr } = useI18n();
  const drawer = useDrawer();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const fields = useMemo(() => policyFields(type), [type]);
  const rows = data.filter((item) => item.type === type);
  const voicePolicies = data.filter((item) => item.type === 'voice' && item.enabled);
  const editing = rows.find((item) => item.id === drawer.editingId);
  const isIdentity = type === 'identity';
  const providerId = (Form.useWatch('providerId', { form, preserve: true }) as string | undefined) || editing?.providerId;
  const provider = providers.find((item) => item.id === providerId);
  useEffect(() => {
    if (!drawer.open) return;
    form.resetFields();
    form.setFieldsValue({
      name: editing?.name ?? '',
      description: editing?.description ?? '',
      enabled: editing?.enabled ?? true,
      providerId: editing?.providerId || undefined,
      voicePolicyId: editing?.voicePolicyId || undefined,
      model: editing?.model || undefined,
      reasoningEffort: editing?.reasoningEffort ?? 'default',
      persona: editing?.persona ?? '',
      systemPrompt: editing?.systemPrompt ?? '',
      skillIds: editing?.skillIds ?? [], mcpIds: editing?.mcpIds ?? [], ruleIds: editing?.ruleIds ?? [],
      toolIds: editing?.toolIds ?? (type === 'identity' ? DEFAULT_IDENTITY_TOOL_NAMES.map((name) => `builtin-${name.replaceAll('_', '-')}`) : []),
      config: type === 'cost' ? { dailyCostLimit: 0, monthlyCostLimit: 0, totalCostLimit: 0, ...editing?.config }
        : type === 'memory' ? { memoryMode: 'manual', maxEntries: 100, retentionDays: 7, memoryContextLength: '32K', memory_enabled: true, ...editing?.config }
          : editableFieldValues(fields, editing?.config),
    });
  }, [drawer.open, editing, form, fields, type]);
  const save = async (values: Record<string, unknown>) => {
    setSaving(true);
    try {
      await api.savePolicy({
        type,
        name: String(values.name ?? ''),
        description: String(values.description ?? ''),
        enabled: Boolean(values.enabled),
        config: type === 'cost' || type === 'memory' ? values.config as JsonObject : { ...(editing?.config ?? {}), ...normalizeFieldValues(fields, values.config as JsonObject) },
        ...(isIdentity ? {
          providerId: String(values.providerId ?? ''),
          voicePolicyId: String(values.voicePolicyId ?? ''),
          model: String(values.model ?? ''),
          persona: String(values.persona ?? ''), systemPrompt: String(values.systemPrompt ?? ''),
          reasoningEffort: values.reasoningEffort as PolicyRecord['reasoningEffort'],
          skillIds: values.skillIds as string[] ?? [], mcpIds: values.mcpIds as string[] ?? [], ruleIds: values.ruleIds as string[] ?? [], toolIds: values.toolIds as string[] ?? [],
        } : type === 'voice' ? { providerId: String(values.providerId ?? '') } : {}),
      }, editing?.id);
      drawer.close(); onRefresh();
    } catch (reason) { onError(reason); }
    finally { setSaving(false); }
  };
  const choices = (kind: LibraryKind) => libraries[kind].map((item) => ({ label: `${item.name}${item.enabled ? '' : ` · ${tr('已停用')}`}`, value: item.id }));
  const columns: TableColumnsType<PolicyRecord> = [
    { title: tr('名称'), dataIndex: 'name', key: 'name', render: (name: string, row) => <div className="table-identity"><span className="identity-icon"><ThunderboltOutlined /></span><span><strong>{name}</strong><small>{row.description || row.id}</small></span></div> },
    { title: tr('概要'), key: 'summary', render: (_, row) => <span className="table-mono">{policySummary(type, row, providers)}</span> },
    { title: tr('状态'), dataIndex: 'enabled', key: 'enabled', render: (enabled: boolean) => <StatusTag enabled={enabled} /> },
    { title: tr('更新于'), dataIndex: 'updatedAt', key: 'updatedAt', render: (value: string) => prettyDate(value, language) },
    { title: '', key: 'actions', align: 'right', render: (_, row) => <Space><Tooltip title={tr('编辑')}><Button aria-label={`${tr('编辑')} ${row.name}`} size="small" icon={<EditOutlined />} onClick={() => drawer.edit(row.id)} /></Tooltip><Switch checked={row.enabled} aria-label={`${row.name} ${tr('启用状态')}`} onChange={(enabled) => void api.savePolicy({ type: row.type, name: row.name, enabled }, row.id).then(onRefresh).catch(onError)} /><Popconfirm title={`${tr('删除策略')}“${row.name}”？`} description={tr('仍被群聊引用的策略无法删除。')} okText={tr('删除')} cancelText={tr('取消')} onConfirm={() => void api.deletePolicy(row.id).then(onRefresh).catch(onError)}><Button aria-label={`${tr('删除')} ${row.name}`} danger size="small" icon={<DeleteOutlined />} /></Popconfirm></Space> },
  ];
  return <div className="tab-panel"><PageToolbar count={rows.length} noun="CAPABILITY POLICIES" action={tr('新增策略')} onCreate={() => drawer.edit()} />
    {rows.length ? <Table<PolicyRecord> rowKey="id" columns={columns} dataSource={rows} pagination={{ pageSize: 8, showSizeChanger: false }} scroll={{ x: 820 }} className="data-table" /> : <EmptyTable title={tr('还没有策略')} description={`${tr('创建可复用的')}${tr(policyTypeNames[type])}${tr('，再在群聊策略中引用。')}`} onCreate={() => drawer.edit()} action={tr('创建策略')} />}
    <Drawer title={<DrawerTitle label="CAPABILITY POLICY" title={`${editing ? tr('编辑策略') : tr('新增策略')} · ${tr(policyTypeNames[type])}`} />} width={620} open={drawer.open} onClose={drawer.close} destroyOnClose footer={<div className="drawer-footer"><Button onClick={drawer.close}>{tr('取消')}</Button><Button type="primary" loading={saving} onClick={() => form.submit()}>{tr('保存策略')}</Button></div>}>
      <Form form={form} layout="vertical" requiredMark={false} onFinish={save}>
        <Form.Item name="name" label={tr('策略名称')} rules={[{ required: true, message: tr('请输入名称') }]}><Input placeholder={tr('例如：群聊默认身份')} /></Form.Item>
        <Form.Item name="description" label={tr('策略说明')}><Input.TextArea rows={2} placeholder={tr('说明该策略的适用范围')} /></Form.Item>
        {type === 'voice' && <Form.Item name="providerId" label={tr('语音供应商')} extra={tr('留空则沿用群聊或身份策略的对话供应商；Fish Audio 等独立语音供应商请在这里选择。')}><Select allowClear placeholder={tr('沿用对话供应商')} options={enabledProviders(providers, 'speech').map((item) => ({ label: item.name, value: item.id }))} onChange={(id: string) => { const selected = providers.find((item) => item.id === id); if (selected?.defaultModel) form.setFieldValue(['config', 'voice_model'], selected.defaultModel); }} /></Form.Item>}
        {isIdentity && <>
          <div className="form-grid two-cols">
            <Form.Item name="providerId" label={tr('AI供应商')}><Select allowClear placeholder={tr('沿用插件默认')} options={enabledProviders(providers, 'text').map((item) => ({ label: item.name, value: item.id }))} /></Form.Item>
            <Form.Item name="model" label={tr('模型')}><AutoComplete options={provider?.models.map((model) => ({ label: model, value: model })) ?? []} placeholder={tr('选择或输入模型 ID')} filterOption /></Form.Item>
          </div>
          <Form.Item name="voicePolicyId" label={tr('默认语音策略')} extra={tr('会话未单独选择语音策略时继承此默认值。')}><Select allowClear placeholder={tr('不继承')} options={voicePolicies.map((item) => ({ label: item.name, value: item.id }))} /></Form.Item>
          <Form.Item name="reasoningEffort" label={tr('思考强度')} extra={tr('模型默认不发送思考强度参数，适用于不支持该参数的模型。')}><Select options={[{ label: tr('模型默认'), value: 'default' }, { label: tr('低 / low'), value: 'low' }, { label: tr('中 / medium'), value: 'medium' }, { label: tr('高 / high'), value: 'high' }]} /></Form.Item>
          <Form.Item name="persona" label={tr('默认人设')} extra={tr('描述身份、语气和风格；使用 /role 角色卡时由角色卡代替，避免两份人设叠加。')}><Input.TextArea rows={4} /></Form.Item>
          <Form.Item name="systemPrompt" label={tr('基础系统规则')} extra={tr('写不随角色变化的约束；群专属规则只追加，不能覆盖此处。')}><Input.TextArea rows={4} /></Form.Item>
          <div className="form-grid three-cols capability-columns">
            <Form.Item name="skillIds" label="Skills"><Select mode="multiple" placeholder={tr('选择可用 Skills')} options={choices('skills')} /></Form.Item>
            <Form.Item name="mcpIds" label="MCP"><Select mode="multiple" placeholder={tr('选择 MCP 服务')} options={choices('mcps')} /></Form.Item>
            <Form.Item name="ruleIds" label="Rules"><Select mode="multiple" placeholder={tr('选择规则集')} options={choices('rules')} /></Form.Item>
          </div>
          <Form.Item name="toolIds" label={tr('授权工具')} extra={tr('仅从已配置的工具目录授权；群聊不能再增加可用工具。')}><Select mode="multiple" placeholder={tr('选择可用工具')} options={tools.map((item) => ({ value: item.id, label: item.config.kind === 'builtin' ? `${item.name} · ${String(item.config.name ?? item.id)}` : item.name, disabled: !item.enabled }))} /></Form.Item>
        </>}
        {type === 'cost' && <><p className="form-note">{tr('预算币种为 USD；0 代表不限额，日/月/总上限均是可复用策略的配置。')}</p><div className="form-grid three-cols">
          <Form.Item name={['config', 'dailyCostLimit']} label={tr('每日限额')} rules={[{ required: true }]}><InputNumber min={0} precision={2} addonBefore="$" className="full-width" /></Form.Item>
          <Form.Item name={['config', 'monthlyCostLimit']} label={tr('每月限额')} rules={[{ required: true }]}><InputNumber min={0} precision={2} addonBefore="$" className="full-width" /></Form.Item>
          <Form.Item name={['config', 'totalCostLimit']} label={tr('总限额')} rules={[{ required: true }]}><InputNumber min={0} precision={2} addonBefore="$" className="full-width" /></Form.Item>
        </div></>}
        {type === 'memory' && <><Form.Item name={['config', 'memoryMode']} label={tr('记忆写入模式')}><Select options={[{ value: 'manual', label: tr('仅 owner 手动 /save') }, { value: 'review', label: tr('自动候选，管理员审核') }, { value: 'auto', label: tr('自动写入') }]} /></Form.Item><div className="form-grid two-cols">
          <Form.Item name={['config', 'maxEntries']} label={tr('最大记忆条数')}><InputNumber min={1} max={1000} className="full-width" /></Form.Item>
          <Form.Item name={['config', 'retentionDays']} label={tr('最近更新后保留天数')}><InputNumber min={1} max={365} className="full-width" /></Form.Item>
        </div><Form.Item name={['config', 'memoryContextLength']} label={tr('自动写入上下文长度')} extra={tr('自动提取记忆时读取的最近群聊上下文长度；越大越完整，但单次提取的 token 费用更高。')}><Select options={MEMORY_CONTEXT_OPTIONS.map((option) => ({ value: option.value, label: `${option.value} · ${option.tokens.toLocaleString()} tokens` }))} /></Form.Item><Form.Item name={['config', 'memory_enabled']} label={tr('启用会话记忆')} valuePropName="checked"><Switch /></Form.Item></>}
        {type !== 'cost' && type !== 'memory' && <SchemaFields fields={fields} path="config" editing={Boolean(editing)} />}
        <Form.Item name="enabled" label={tr('启用状态')} valuePropName="checked"><Switch checkedChildren={tr('启用')} unCheckedChildren={tr('停用')} /></Form.Item>
      </Form>
    </Drawer>
  </div>;
}

function ProvidersPanel({ data, onRefresh, onError }: { data: ProviderRecord[]; onRefresh: () => void; onError: (error: unknown) => void }) {
  const { tr } = useI18n();
  const drawer = useDrawer();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const editing = data.find((item) => item.id === drawer.editingId);
  const models = Form.useWatch('models', { form, preserve: true }) as string[] | undefined;
  const kind = (Form.useWatch('kind', { form, preserve: true }) as ProviderKind | undefined) ?? editing?.kind ?? 'text';
  useEffect(() => {
    if (!drawer.open) return;
    form.resetFields();
    form.setFieldsValue({ name: editing?.name ?? '', baseUrl: editing?.baseUrl ?? '', apiKey: '', enabled: editing?.enabled ?? true, kind: editing?.kind ?? 'text', models: editing?.models ?? [], defaultModel: editing?.defaultModel ?? '', priceMultiplier: editing?.priceMultiplier ?? 1, mediaCapabilities: editing?.mediaCapabilities ?? ['image'] });
  }, [drawer.open, editing, form]);
  const save = async (values: { name: string; baseUrl: string; apiKey?: string; enabled: boolean; kind?: ProviderKind; defaultModel?: string; models?: string[]; priceMultiplier?: number; mediaCapabilities?: ProviderRecord['mediaCapabilities'] }) => {
    setSaving(true);
    try {
      const providerKindValue = values.kind ?? 'text';
      await api.saveProvider({
        name: values.name, baseUrl: values.baseUrl, ...(values.apiKey ? { apiKey: values.apiKey } : {}), enabled: values.enabled,
        kind: providerKindValue,
        ...(providerKindValue === 'text' ? {} : { defaultModel: String(values.defaultModel ?? '') }),
        models: values.models ?? [], priceMultiplier: values.priceMultiplier ?? 1,
        mediaCapabilities: providerKindValue === 'text' ? values.mediaCapabilities ?? ['image'] : [],
      }, editing?.id);
      drawer.close(); onRefresh();
    } catch (reason) { onError(reason); }
    finally { setSaving(false); }
  };
  const discoverModels = async () => {
    if (!editing) return;
    setDiscovering(true);
    try {
      const foundModels = await api.discoverModels(editing.id);
      form.setFieldValue('models', [...new Set([...(models ?? []), ...foundModels])]);
      if (foundModels.length === 0) onError(new Error(tr('供应商未返回可用模型')));
    } catch (reason) {
      onError(reason);
    } finally {
      setDiscovering(false);
    }
  };
  const columns: TableColumnsType<ProviderRecord> = [
    { title: tr('供应商'), dataIndex: 'name', key: 'name', render: (name: string, row) => <div className="table-identity"><span className="identity-icon"><ApiOutlined /></span><span><strong>{name}</strong><small>{row.baseUrl}</small></span></div> },
    { title: tr('类型'), dataIndex: 'kind', key: 'kind', render: (value?: ProviderKind) => <Tag>{value === 'video' ? tr('视频接口') : value === 'speech' ? tr('语音接口') : tr('文本接口')}</Tag> },
    { title: tr('模型'), dataIndex: 'models', key: 'models', render: (values: string[], row) => {
      const rest = values.filter((value) => value !== row.defaultModel);
      const shown = rest.slice(0, row.defaultModel ? 2 : 3);
      return <div className="model-tags">{row.defaultModel ? <Tag color="processing">{row.defaultModel}</Tag> : null}{shown.map((value) => <Tag key={value}>{value}</Tag>)}{!values.length ? <span className="muted">{tr('尚未登记')}</span> : null}{rest.length > shown.length && <span>+{rest.length - shown.length}</span>}</div>;
    } },
    { title: tr('API 计价倍率'), dataIndex: 'priceMultiplier', key: 'priceMultiplier', align: 'right', render: (value?: number) => <span className="table-mono">× {value ?? 1}</span> },
    { title: tr('密钥'), dataIndex: 'apiKey', key: 'apiKey', render: (value: string) => value ? <span className="secret-mask">••••••••</span> : <span className="muted">{tr('未配置')}</span> },
    { title: tr('状态'), dataIndex: 'enabled', key: 'enabled', render: (enabled: boolean) => <StatusTag enabled={enabled} /> },
    { title: '', key: 'actions', align: 'right', render: (_, row) => <Space><Tooltip title={tr('编辑供应商')}><Button aria-label={`${tr('编辑')} ${row.name}`} size="small" icon={<EditOutlined />} onClick={() => drawer.edit(row.id)} /></Tooltip><Switch checked={row.enabled} aria-label={`${row.name} ${tr('启用状态')}`} onChange={(enabled) => void api.saveProvider({ ...row, enabled }, row.id).then(onRefresh).catch(onError)} /><Popconfirm title={`${tr('删除供应商')}“${row.name}”？`} okText={tr('删除')} cancelText={tr('取消')} onConfirm={() => void api.deleteProvider(row.id).then(onRefresh).catch(onError)}><Button aria-label={`${tr('删除')} ${row.name}`} danger size="small" icon={<DeleteOutlined />} /></Popconfirm></Space> },
  ];
  return <div className="tab-panel"><PageToolbar count={data.length} noun="MODEL PROVIDERS" action={tr('新增供应商')} onCreate={() => drawer.edit()} />
    {data.length ? <Table<ProviderRecord> rowKey="id" columns={columns} dataSource={data} pagination={{ pageSize: 8, showSizeChanger: false }} scroll={{ x: 860 }} className="data-table" /> : <EmptyTable title={tr('还没有AI供应商')} description={tr('添加文本、视频或语音接口，并登记可用的模型 ID。')} onCreate={() => drawer.edit()} action={tr('添加供应商')} />}
    <Drawer title={<DrawerTitle label="MODEL PROVIDER" title={editing ? tr('编辑供应商') : tr('新增供应商')} />} width={560} open={drawer.open} onClose={drawer.close} destroyOnClose footer={<div className="drawer-footer"><Button onClick={drawer.close}>{tr('取消')}</Button><Button type="primary" loading={saving} onClick={() => form.submit()}>{tr('保存供应商')}</Button></div>}>
      <Form form={form} layout="vertical" requiredMark={false} onFinish={save}>
        <Form.Item name="name" label={tr('供应商名称')} rules={[{ required: true, message: tr('请输入供应商名称') }]}><Input placeholder={tr('例如：团队模型网关')} /></Form.Item>
        <Form.Item name="kind" label={tr('接口类型')} extra={tr('文本接口用于对话与附件读取；视频、语音接口用于设置默认模型和对应工具。')}><Select options={[{ value: 'text', label: tr('文本接口') }, { value: 'video', label: tr('视频接口') }, { value: 'speech', label: tr('语音接口') }]} /></Form.Item>
        <Form.Item name="baseUrl" label="API Base URL" rules={[{ required: true, message: tr('请输入 Base URL') }, { type: 'url', message: tr('请输入有效 URL') }]}><Input placeholder="https://api.example.com/v1" /></Form.Item>
        <Form.Item name="apiKey" label="API Key" extra={editing ? tr('为安全起见密钥不会回显；留空表示保持现有密钥。') : tr('密钥由服务端保存，请勿分享控制台截图。')}><Input.Password autoComplete="new-password" placeholder={editing ? tr('留空以保持现有密钥') : tr('输入 API Key')} /></Form.Item>
        <Form.Item name="priceMultiplier" label={tr('API 计价倍率')} extra={tr('默认 1。该 API 的模型成本按基础模型单价乘以此倍率估算。')} rules={[{ required: true, message: tr('此字段为必填项') }]}><InputNumber min={0} precision={4} step={0.1} className="full-width" addonBefore="×" /></Form.Item>
        {kind === 'text' && <Form.Item name="mediaCapabilities" label={tr('附件读取能力')} extra={tr('仅表示该供应商的模型能直接读取用户发来的图片/音频/视频/文件；生图、生视频和语音合成按工具与语音策略单独配置，不受此处限制。')}><Select mode="multiple" virtual={false} allowClear placeholder={tr('选择供应商支持的附件读取能力')} options={[{ value: 'image', label: tr('图片') }, { value: 'audio', label: tr('音频') }, { value: 'video', label: tr('视频') }, { value: 'file', label: tr('文件') }]} /></Form.Item>}
        <Form.Item name="models" label={tr('可用模型')} extra={tr('输入模型 ID 后按 Enter 添加，也可先保存后自动获取。')}><Select mode="tags" tokenSeparators={[',', '，', ' ']} placeholder="gpt-4o-mini" /></Form.Item>
        {kind !== 'text' && <Form.Item name="defaultModel" label={tr('默认模型')} extra={tr('从可用模型中选择；视频工具或语音策略未填模型时使用此默认值。')}><Select showSearch allowClear placeholder={tr('选择默认模型')} options={(models ?? []).map((model) => ({ value: model, label: model }))} /></Form.Item>}
        <div className="discover-row"><Button icon={<ReloadOutlined />} loading={discovering} disabled={!editing} onClick={() => void discoverModels()}>{tr('自动获取模型')}</Button><span>{editing ? tr('通过服务端安全请求供应商 /models') : tr('请先保存供应商，再获取模型列表')}</span></div>
        <Form.Item name="enabled" label={tr('启用状态')} valuePropName="checked"><Switch checkedChildren={tr('启用')} unCheckedChildren={tr('停用')} /></Form.Item>
      </Form>
    </Drawer>
  </div>;
}

function PricesPanel({ data, onRefresh, onError }: { data: ModelPriceRecord[]; onRefresh: () => void; onError: (error: unknown) => void }) {
  const { tr } = useI18n();
  const { message } = AntApp.useApp();
  const drawer = useDrawer();
  const [form] = Form.useForm<ModelPriceRecord>();
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importingAll, setImportingAll] = useState(false);
  const [presetIds, setPresetIds] = useState<string[]>([]);
  const editing = data.find((item) => item.id === drawer.editingId);
  useEffect(() => {
    if (!drawer.open) return;
    form.resetFields();
    form.setFieldsValue({ name: editing?.name ?? '', model: editing?.model ?? '', inputCostPerMillion: editing?.inputCostPerMillion ?? 0, outputCostPerMillion: editing?.outputCostPerMillion ?? 0, cacheInputCostPerMillion: editing?.cacheInputCostPerMillion, imageTextInputCostPerMillion: editing?.imageTextInputCostPerMillion, imageInputCostPerMillion: editing?.imageInputCostPerMillion, imageCachedInputCostPerMillion: editing?.imageCachedInputCostPerMillion, imageOutputCostPerMillion: editing?.imageOutputCostPerMillion, imageCostPer1K: editing?.imageCostPer1K, imageCostPer2K: editing?.imageCostPer2K, imageCostPer4K: editing?.imageCostPer4K, videoCostPerSecond: editing?.videoCostPerSecond, videoCostPerSecondHd: editing?.videoCostPerSecondHd, unit: editing?.unit ?? 'tokens', sourceUrl: editing?.sourceUrl ?? '', enabled: editing?.enabled ?? true });
  }, [drawer.open, editing, form]);
  const save = async (values: Omit<ModelPriceRecord, 'cacheInputCostPerMillion'> & { cacheInputCostPerMillion?: number | null }) => {
    setSaving(true);
    try {
      await api.savePrice({ ...values, currency: 'USD' }, editing?.id);
      drawer.close(); onRefresh();
    } catch (reason) { onError(reason); }
    finally { setSaving(false); }
  };
  const importPresets = async () => {
    setImporting(true);
    let imported = 0;
    try {
      for (const preset of MODEL_PRICE_PRESETS.filter((item) => presetIds.includes(item.id) && !data.some((saved) => saved.model === item.model))) {
        await api.savePrice({ name: preset.name, model: preset.model, inputCostPerMillion: preset.inputCostPerMillion, outputCostPerMillion: preset.outputCostPerMillion, cacheInputCostPerMillion: preset.cacheInputCostPerMillion, imageTextInputCostPerMillion: preset.imageTextInputCostPerMillion, imageInputCostPerMillion: preset.imageInputCostPerMillion, imageCachedInputCostPerMillion: preset.imageCachedInputCostPerMillion, imageOutputCostPerMillion: preset.imageOutputCostPerMillion, imageCostPer1K: preset.imageCostPer1K, imageCostPer2K: preset.imageCostPer2K, imageCostPer4K: preset.imageCostPer4K, videoCostPerSecond: preset.videoCostPerSecond, videoCostPerSecondHd: preset.videoCostPerSecondHd, currency: preset.currency, unit: preset.unit ?? 'tokens', sourceUrl: preset.sourceUrl, enabled: true });
        imported += 1;
      }
      message.success(`${tr('已导入预置单价')}：${imported}`);
      setPresetIds([]);
    } catch (reason) {
      onError(new Error(`${tr('已导入预置单价')}：${imported}；${formatError(reason)}`));
    } finally {
      setImporting(false);
      if (imported > 0) onRefresh();
    }
  };
  const importAllPresets = async () => {
    const missing = MODEL_PRICE_PRESETS.filter((item) => !data.some((saved) => saved.model === item.model));
    if (!missing.length) { message.info(tr('所有预置模型都已有单价')); return; }
    setImportingAll(true);
    let imported = 0;
    try {
      for (const preset of missing) {
        await api.savePrice({ name: preset.name, model: preset.model, inputCostPerMillion: preset.inputCostPerMillion, outputCostPerMillion: preset.outputCostPerMillion, cacheInputCostPerMillion: preset.cacheInputCostPerMillion, imageTextInputCostPerMillion: preset.imageTextInputCostPerMillion, imageInputCostPerMillion: preset.imageInputCostPerMillion, imageCachedInputCostPerMillion: preset.imageCachedInputCostPerMillion, imageOutputCostPerMillion: preset.imageOutputCostPerMillion, imageCostPer1K: preset.imageCostPer1K, imageCostPer2K: preset.imageCostPer2K, imageCostPer4K: preset.imageCostPer4K, videoCostPerSecond: preset.videoCostPerSecond, videoCostPerSecondHd: preset.videoCostPerSecondHd, currency: preset.currency, unit: preset.unit ?? 'tokens', sourceUrl: preset.sourceUrl, enabled: true });
        imported += 1;
      }
      message.success(`${tr('已导入预置单价')}：${imported}`);
    } catch (reason) {
      onError(new Error(`${tr('已导入预置单价')}：${imported}；${formatError(reason)}`));
    } finally {
      setImportingAll(false);
      if (imported > 0) onRefresh();
    }
  };
  const columns: TableColumnsType<ModelPriceRecord> = [
    { title: tr('模型'), dataIndex: 'model', key: 'model', width: 160, render: (value: string, row) => <div className="model-cell">{value}<small>{row.name}</small></div> },
    { title: tr('计价单位'), dataIndex: 'unit', key: 'unit', width: 90, render: (value?: string) => value === 'characters' ? tr('百万字符') : tr('百万 token') },
    { title: tr('输入成本'), dataIndex: 'inputCostPerMillion', key: 'input', width: 90, align: 'right', render: (value: number) => <span className="table-mono">${value}</span> },
    { title: tr('输出成本'), dataIndex: 'outputCostPerMillion', key: 'output', width: 90, align: 'right', render: (value: number) => <span className="table-mono">${value}</span> },
    { title: tr('缓存输入单价'), dataIndex: 'cacheInputCostPerMillion', key: 'cache', width: 110, align: 'right', render: (value?: number) => <span className="table-mono">{value === undefined ? '—' : `$${value}`}</span> },
    { title: tr('图像输出单价'), dataIndex: 'imageOutputCostPerMillion', key: 'image-output', width: 110, align: 'right', render: (value?: number) => <span className="table-mono">{value === undefined ? '—' : `$${value}`}</span> },
    { title: tr('媒体单价'), key: 'media-price', width: 170, align: 'right', render: (_, row) => <span className="table-mono">{[row.imageCostPer1K !== undefined ? `1K $${row.imageCostPer1K}` : '', row.imageCostPer2K !== undefined ? `2K $${row.imageCostPer2K}` : '', row.imageCostPer4K !== undefined ? `4K $${row.imageCostPer4K}` : '', row.videoCostPerSecond !== undefined ? `视频 $${row.videoCostPerSecond}/s` : ''].filter(Boolean).join(' · ') || '—'}</span> },
    { title: tr('计价来源'), dataIndex: 'sourceUrl', key: 'source', width: 240, ellipsis: true, render: (value: string | undefined, row) => <span className="price-source" title={value}>{value || tr('手动登记')} · {prettyDate(row.updatedAt)}</span> },
    { title: tr('状态'), dataIndex: 'enabled', key: 'enabled', width: 90, render: (value: boolean) => <StatusTag enabled={value} /> },
    { title: '', key: 'actions', width: 110, align: 'right', render: (_, row) => <Space><Button size="small" aria-label={`${tr('编辑')} ${row.model}`} icon={<EditOutlined />} onClick={() => drawer.edit(row.id)} /><Switch checked={row.enabled} aria-label={`${row.model} ${tr('启用状态')}`} onChange={(enabled) => void api.savePrice({ ...row, enabled }, row.id).then(onRefresh).catch(onError)} /><Popconfirm title={`${tr('删除模型单价')} ${row.model}？`} okText={tr('删除')} cancelText={tr('取消')} onConfirm={() => void api.deletePrice(row.id).then(onRefresh).catch(onError)}><Button danger size="small" aria-label={`${tr('删除')} ${row.model}`} icon={<DeleteOutlined />} /></Popconfirm></Space> },
  ];
  return <div className="tab-panel"><PageToolbar count={data.length} noun="USD / 1M UNITS" action={tr('新增模型单价')} onCreate={() => drawer.edit()} />
    <p className="form-note">{tr('预置为公开价目快照，可能包含第三方比价，不会自动更新；导入前请核对来源。')} {tr('文本价格核对日期')}：{MODEL_PRICE_CHECKED_AT} · {tr('图像价格核对日期')}：{IMAGE_MODEL_PRICE_CHECKED_AT} · {tr('视频价格核对日期')}：{MEDIA_MODEL_PRICE_CHECKED_AT}</p>
    <p className="form-note">{tr('未登记单价的文本模型按默认 $3 输入 / $15 输出每百万 token 计费，不再拒绝执行。')}</p>
    <div className="preset-import"><Select mode="multiple" virtual={false} optionFilterProp="label" value={presetIds} onChange={setPresetIds} aria-label={tr('选择预置模型单价')} placeholder={tr('选择预置模型单价')} options={MODEL_PRICE_PRESETS.map((item) => ({ label: `${item.name} · ${item.videoCostPerSecond !== undefined ? `视频 $${item.videoCostPerSecond}/s` : item.imageCostPer1K !== undefined ? `图片 1K $${item.imageCostPer1K}` : `$${item.inputCostPerMillion} / $${item.outputCostPerMillion}`}`, value: item.id, disabled: data.some((saved) => saved.model === item.model) }))} /><Button loading={importing} disabled={!presetIds.length} onClick={() => void importPresets()}>{tr('导入所选预置')}</Button><Popconfirm title={tr('导入全部缺少的预置？')} okText={tr('导入')} cancelText={tr('取消')} onConfirm={() => void importAllPresets()}><Button loading={importingAll}>{tr('导入全部缺少的预置')}</Button></Popconfirm></div>
    {data.length ? <Table<ModelPriceRecord> rowKey="id" dataSource={data} columns={columns} className="data-table" scroll={{ x: 1260 }} pagination={{ pageSize: 8, showSizeChanger: false }} /> : <EmptyTable title={tr('还没有模型单价')} description={tr('手动登记或选择官方预置导入，再在群聊选择模型。')} />}
    <Drawer title={<DrawerTitle label="MODEL PRICING" title={editing ? tr('编辑模型单价') : tr('新增模型单价')} />} width={560} open={drawer.open} onClose={drawer.close} destroyOnClose footer={<div className="drawer-footer"><Button onClick={drawer.close}>{tr('取消')}</Button><Button type="primary" loading={saving} onClick={() => form.submit()}>{tr('保存')}</Button></div>}>
      <Form form={form} layout="vertical" requiredMark={false} onFinish={save}>
        <Form.Item name="name" label={tr('名称')} rules={[{ required: true, message: tr('请输入名称') }]}><Input /></Form.Item>
        <Form.Item name="model" label={tr('模型 ID')} extra={tr('与供应商模型 ID 对齐；精确匹配优先，也支持版本后缀。')} rules={[{ required: true, message: tr('此字段为必填项') }]}><Input /></Form.Item>
        <div className="form-grid two-cols">
          <Form.Item name="inputCostPerMillion" label={tr('输入成本')} rules={[{ required: true, message: tr('此字段为必填项') }]}><InputNumber min={0} precision={6} addonBefore="$" /></Form.Item>
          <Form.Item name="outputCostPerMillion" label={tr('输出成本')} rules={[{ required: true, message: tr('此字段为必填项') }]}><InputNumber min={0} precision={6} addonBefore="$" /></Form.Item>
          <Form.Item name="cacheInputCostPerMillion" label={tr('缓存输入单价')}><InputNumber min={0} precision={6} addonBefore="$" /></Form.Item>
        </div>
        <div className="form-section-heading"><span>{tr('图像生成模态价格')}</span><small>USD / 1M TOKEN</small></div>
        <div className="form-grid two-cols">
          <Form.Item name="imageTextInputCostPerMillion" label={tr('图像文本输入单价')}><InputNumber min={0} precision={6} addonBefore="$" className="full-width" /></Form.Item>
          <Form.Item name="imageInputCostPerMillion" label={tr('图像输入单价')}><InputNumber min={0} precision={6} addonBefore="$" className="full-width" /></Form.Item>
          <Form.Item name="imageCachedInputCostPerMillion" label={tr('图像缓存输入单价')}><InputNumber min={0} precision={6} addonBefore="$" className="full-width" /></Form.Item>
          <Form.Item name="imageOutputCostPerMillion" label={tr('图像输出单价')}><InputNumber min={0} precision={6} addonBefore="$" className="full-width" /></Form.Item>
        </div>
        <div className="form-section-heading"><span>{tr('按张 / 按秒单价')}</span><small>USD</small></div>
        <div className="form-grid three-cols">
          <Form.Item name="imageCostPer1K" label={tr('生图 1K 单价')}><InputNumber min={0} precision={4} addonBefore="$" className="full-width" /></Form.Item>
          <Form.Item name="imageCostPer2K" label={tr('生图 2K 单价')}><InputNumber min={0} precision={4} addonBefore="$" className="full-width" /></Form.Item>
          <Form.Item name="imageCostPer4K" label={tr('生图 4K 单价')}><InputNumber min={0} precision={4} addonBefore="$" className="full-width" /></Form.Item>
        </div>
        <div className="form-grid two-cols">
          <Form.Item name="videoCostPerSecond" label={tr('视频每秒单价（768P）')}><InputNumber min={0} precision={6} addonBefore="$" addonAfter="/s" className="full-width" /></Form.Item>
          <Form.Item name="videoCostPerSecondHd" label={tr('视频每秒单价（1080P）')} extra={tr('留空沿用 768P 单价。')}><InputNumber min={0} precision={6} addonBefore="$" addonAfter="/s" className="full-width" /></Form.Item>
        </div>
        <p className="form-note">{tr('群聊选择生图档位或视频分辨率后，按这里对应的单价计费；留空时使用工具配置的兜底价，不会按 0 计费。')}</p>
        <Form.Item name="unit" label={tr('计价单位')}><Select options={[{ value: 'tokens', label: tr('百万 token') }, { value: 'characters', label: tr('百万字符') }]} /></Form.Item>
        <p className="form-note">{tr('价格按 USD / 百万所选单位登记。缓存单价可选，未填写时使用标准输入单价。')}</p>
        <Form.Item name="sourceUrl" label={tr('来源地址')} rules={[{ type: 'url', message: tr('请输入有效 URL') }]}><Input /></Form.Item>
        <Form.Item name="enabled" label={tr('启用状态')} valuePropName="checked"><Switch /></Form.Item>
      </Form>
    </Drawer>
  </div>;
}

function DetailValue({ value, labels = {} }: { value: unknown; labels?: Record<string, string> }) {
  const { tr } = useI18n();
  if (value === null || value === undefined) return <span className="muted">—</span>;
  if (typeof value === 'boolean') return <span>{value ? tr('是') : tr('否')}</span>;
  if (typeof value === 'string' || typeof value === 'number') return <span className="detail-text">{String(value)}</span>;
  if (Array.isArray(value)) return value.length ? <ol className="detail-list">{value.map((item, index) => <li key={index}><DetailValue value={item} labels={labels} /></li>)}</ol> : <span className="muted">{tr('空列表')}</span>;
  if (typeof value === 'object') return <DetailFields values={value as JsonObject} labels={labels} />;
  return <span>{String(value)}</span>;
}

function DetailFields({ values, labels = {} }: { values: JsonObject; labels?: Record<string, string> }) {
  const { tr } = useI18n();
  const entries = Object.entries(values);
  const knownLabels: Record<string, string> = { userName: tr('用户昵称'), promptTokens: tr('输入 token'), completionTokens: tr('输出 token'), cachedPromptTokens: tr('缓存输入 token'), inputCharacters: tr('输入字符数'), conversationType: tr('会话类型'), messageId: tr('消息 ID'), seq: tr('发送序号') };
  return entries.length ? <dl className="detail-fields">{entries.map(([key, value]) => <div key={key}><dt>{labels[key] ?? knownLabels[key] ?? key}</dt><dd><DetailValue value={value} labels={labels} /></dd></div>)}</dl> : <span className="muted">{tr('没有详情字段')}</span>;
}

function LibraryPanel({ kind, data, onRefresh, onError }: { kind: LibraryKind; data: LibraryRecord[]; onRefresh: () => void; onError: (error: unknown) => void }) {
  const { language, tr } = useI18n();
  const { message } = AntApp.useApp();
  const drawer = useDrawer();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [sourceQuery, setSourceQuery] = useState('');
  const [sourceInput, setSourceInput] = useState('');
  const [skillHub, setSkillHub] = useState('all');
  const [sourceItems, setSourceItems] = useState<CapabilitySourceItem[]>([]);
  const [sourceBusy, setSourceBusy] = useState(false);
  const [importingKey, setImportingKey] = useState('');
  const editing = data.find((item) => item.id === drawer.editingId);
  const compactNumber = (value: number) => new Intl.NumberFormat(language === 'en' ? 'en-US' : 'zh-CN', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
  const searchSources = async (query = sourceQuery, hub = skillHub) => {
    setSourceBusy(true);
    try { setSourceItems(await api.searchCapabilitySources(kind, query, kind === 'skills' ? hub : undefined)); }
    catch (reason) { onError(reason); }
    finally { setSourceBusy(false); }
  };
  const openImport = () => {
    setImportOpen(true);
    setSourceItems([]);
    setSourceQuery('');
    setSourceInput('');
    setSkillHub('all');
    void searchSources('', 'all');
  };
  const importSource = async (item?: CapabilitySourceItem) => {
    const source = item?.source ?? sourceInput.trim();
    if (!item && !source) { onError(new Error(tr(kind === 'skills' ? '请输入 SkillHub 链接或 owner/repo/skill' : '请输入规则链接或 owner/repo/path'))); return; }
    setImportingKey(item?.id ?? 'manual');
    try {
      if (kind === 'mcps') {
        if (!item) return;
        await api.importCapabilitySource(kind, { name: item.name, description: item.description, url: item.source });
      } else {
        await api.importCapabilitySource(kind, { source });
      }
      message.success(tr('已导入在线源'));
      setImportOpen(false);
      onRefresh();
    } catch (reason) { onError(reason); }
    finally { setImportingKey(''); }
  };
  useEffect(() => {
    if (!drawer.open) return;
    form.resetFields();
    form.setFieldsValue({
      name: editing?.name ?? '',
      description: editing?.description ?? '',
      enabled: editing?.enabled ?? true,
      config: {
        prompt: '', content: '', url: '',
        ...(editing?.config ?? {}),
        allowedTools: editing?.config.allowedTools ?? editing?.config.tools ?? [],
        authToken: '',
      },
    });
  }, [drawer.open, editing, form]);
  const save = async (values: { name: string; description?: string; enabled: boolean; config?: JsonObject }) => {
    setSaving(true);
    try {
      const fields = kind === 'mcps' ? ['url', 'authToken', 'allowedTools'] : kind === 'skills' ? ['prompt', 'content'] : ['content'];
      const config = { ...(editing?.config ?? {}) };
      for (const key of fields) {
        const value = values.config?.[key];
        if (key === 'authToken' && !value) continue;
        config[key] = value ?? (key === 'allowedTools' ? [] : '');
      }
      await api.saveLibrary(kind, {
        name: values.name,
        description: values.description ?? '',
        enabled: values.enabled,
        config,
      }, editing?.id);
      drawer.close(); onRefresh();
    } catch (reason) { onError(reason); }
    finally { setSaving(false); }
  };
  const columns: TableColumnsType<LibraryRecord> = [
    { title: tr('能力字段'), dataIndex: 'name', key: 'name', render: (name: string, row) => <div className="table-identity"><span className="identity-icon"><ToolOutlined /></span><span><strong>{name}</strong><small>{row.id}</small></span></div> },
    { title: tr('说明'), dataIndex: 'description', key: 'description', render: (value: string) => value || '—' },
    { title: tr('状态'), dataIndex: 'enabled', key: 'enabled', render: (enabled: boolean) => <StatusTag enabled={enabled} /> },
    { title: tr('更新于'), dataIndex: 'updatedAt', key: 'updatedAt', render: (value: string) => prettyDate(value, language) },
    { title: '', key: 'actions', align: 'right', render: (_, row) => <Space><Tooltip title={tr('编辑')}><Button aria-label={`${tr('编辑')} ${row.name}`} size="small" icon={<EditOutlined />} onClick={() => drawer.edit(row.id)} /></Tooltip><Switch checked={row.enabled} aria-label={`${row.name} ${tr('启用状态')}`} onChange={(enabled) => void api.saveLibrary(kind, { ...row, enabled }, row.id).then(onRefresh).catch(onError)} /><Popconfirm title={`${tr('删除')}“${row.name}”？`} okText={tr('删除')} cancelText={tr('取消')} onConfirm={() => void api.deleteLibrary(kind, row.id).then(onRefresh).catch(onError)}><Button aria-label={`${tr('删除')} ${row.name}`} danger size="small" icon={<DeleteOutlined />} /></Popconfirm></Space> },
  ];
  return <div className="tab-panel"><PageToolbar count={data.length} noun={libraryNames[kind].toUpperCase()} action={`${tr('新增')} ${libraryNames[kind]}`} onCreate={() => drawer.edit()} />
    <div className="library-source-bar"><Button icon={<CloudServerOutlined />} onClick={openImport}>{tr('从在线源导入')}</Button><span className="form-note">{tr('Skill 来自 SkillHub，MCP 来自官方 Registry，规则来自 GitHub 规则库。')}</span></div>
    {data.length ? <Table<LibraryRecord> rowKey="id" columns={columns} dataSource={data} pagination={{ pageSize: 8, showSizeChanger: false }} scroll={{ x: 760 }} className="data-table" /> : <EmptyTable title={`${tr('还没有')} ${libraryNames[kind]}`} description={`${tr('添加')} ${libraryNames[kind]}${tr('，再按群聊策略选择启用范围。')}`} onCreate={() => drawer.edit()} action={`${tr('新增')} ${libraryNames[kind]}`} />}
    <Modal title={<DrawerTitle label="ONLINE SOURCE" title={`${tr('从在线源导入')} · ${libraryNames[kind]}`} />} open={importOpen} onCancel={() => setImportOpen(false)} footer={null} width={kind === 'skills' ? 760 : 660} destroyOnClose>
      {kind === 'skills' && <div className="source-hub-row">
        <span className="form-note">{tr('技能来源')}</span>
        <Select value={skillHub} aria-label={tr('技能来源')} options={SKILL_HUB_OPTIONS.map((item) => ({ value: item.value, label: tr(item.label) }))}
          onChange={(value: string) => { setSkillHub(value); void searchSources(sourceQuery, value); }} />
        <span className="form-note">{tr('原版偏英文，国内站提供中文描述与分类；可先看全部来源。')}</span>
      </div>}
      <Space.Compact className="full-width">
        <Input value={sourceQuery} onChange={(event) => setSourceQuery(event.target.value)} onPressEnter={() => void searchSources()} allowClear
          placeholder={kind === 'skills' ? tr(skillHub === 'skillhub-cn' ? '搜索国内 SkillHub 技能' : skillHub === 'palebluedot' ? '搜索原版 SkillHub 技能' : '搜索原版和国内 SkillHub 技能') : kind === 'mcps' ? tr('搜索 MCP 官方 Registry') : tr('搜索规则名称')} />
        <Button loading={sourceBusy} onClick={() => void searchSources()}>{tr('搜索')}</Button>
      </Space.Compact>
      {(kind === 'skills' || kind === 'rules') && <div className="source-manual">
        <Input value={sourceInput} onChange={(event) => setSourceInput(event.target.value)} allowClear
          placeholder={kind === 'skills' ? 'https://skillhub.cn/skills/slug 或 https://skills.palebluedot.live/en/skill/owner/repo/skill' : 'https://github.com/owner/repo 或 raw 规则链接'} />
        <Button type="primary" loading={importingKey === 'manual'} onClick={() => void importSource()}>{tr('按链接导入')}</Button>
      </div>}
      {sourceBusy ? <Skeleton active paragraph={{ rows: 4 }} /> : sourceItems.length ? <div className="source-list">
        {sourceItems.map((item, index) => <div className="source-item" key={`${item.id}-${item.source}-${index}`}>
          <div className="source-copy">
            <div className="source-title-row"><strong>{item.name}</strong>{item.hubName && <span className="source-hub-chip">{item.hubName}</span>}</div>
            <small className="source-desc">{item.description || item.source}</small>
            {(item.category || item.author || item.version || item.downloads !== undefined || item.stars !== undefined || item.tags?.length) && <div className="source-meta-row">
              {item.category && <span>{tr('分类')}：{item.category}</span>}
              {item.author && <span>{tr('作者')}：{item.author}</span>}
              {item.version && <span>v{item.version}</span>}
              {item.downloads !== undefined && <span>{tr('下载')} {compactNumber(item.downloads)}</span>}
              {item.stars !== undefined && <span>{tr('收藏')} {compactNumber(item.stars)}</span>}
              {item.tags?.slice(0, 4).map((tag) => <span className="source-tag" key={tag}>{tag}</span>)}
            </div>}
            {item.hint && <em>{item.hint}</em>}
          </div>
          <Button size="small" type="primary" loading={importingKey === item.id} onClick={() => void importSource(item)}>{item.requiresAuth ? tr('导入并配置令牌') : tr('导入')}</Button>
        </div>)}
      </div> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tr('没有找到可导入的条目；可切换来源或改用上方链接直接导入。')} />}
    </Modal>
    <Drawer title={<DrawerTitle label={`${kind.toUpperCase()} / LIBRARY`} title={editing ? `${tr('编辑')} ${libraryNames[kind]}` : `${tr('新增')} ${libraryNames[kind]}`} />} width={560} open={drawer.open} onClose={drawer.close} destroyOnClose footer={<div className="drawer-footer"><Button onClick={drawer.close}>{tr('取消')}</Button><Button type="primary" loading={saving} onClick={() => form.submit()}>{tr('保存')}</Button></div>}>
      <Form form={form} layout="vertical" requiredMark={false} onFinish={save}>
        <Form.Item name="name" label={tr('名称')} rules={[{ required: true, message: tr('请输入名称') }]}><Input /></Form.Item>
        <Form.Item name="description" label={tr('说明')}><Input.TextArea rows={3} /></Form.Item>
        <div className="schema-fields">
          <div className="form-section-heading"><span>{tr('能力配置')}</span><small>{libraryNames[kind]}</small></div>
          {kind === 'skills' && <Form.Item name={['config', 'prompt']} label={tr('Skill 提示词')} extra={tr('为模型说明何时使用此能力，以及如何执行。')}><Input.TextArea rows={5} /></Form.Item>}
          {kind !== 'mcps' && <Form.Item name={['config', 'content']} label={kind === 'rules' ? tr('规则内容') : tr('Skill 内容')} extra={kind === 'rules' ? tr('规则将作为群聊模型上下文的一部分。') : tr('能力的详细步骤或参考内容，不需要填写 JSON。')}><Input.TextArea rows={7} /></Form.Item>}
          {kind === 'mcps' && <>
            <Form.Item name={['config', 'url']} label={tr('MCP 服务地址')} extra={tr('填写支持 HTTP 的 MCP 服务端点。')} rules={[{ required: true, message: tr('请输入有效 URL') }, { type: 'url', message: tr('请输入有效 URL') }]}><Input /></Form.Item>
            <Form.Item name={['config', 'authToken']} label={tr('MCP 访问令牌')} extra={tr('可选。令牌由服务端保存；编辑时留空保持原值。')}><Input.Password autoComplete="new-password" placeholder={editing ? tr('留空保持现有值') : undefined} /></Form.Item>
            <Form.Item name={['config', 'allowedTools']} label={tr('允许的 MCP 工具')} extra={tr('输入工具名称并按 Enter 添加；留空允许该服务的全部工具。')}><Select mode="tags" tokenSeparators={[',', '，', ' ']} /></Form.Item>
          </>}
          {editing && Object.keys(editing.config).some((key) => !(kind === 'mcps' ? ['url', 'authToken', 'allowedTools'] : kind === 'skills' ? ['prompt', 'content'] : ['content']).includes(key)) && <details className="legacy-fields"><summary>{tr('已有扩展字段（保存时保留）')}</summary><DetailFields values={Object.fromEntries(Object.entries(editing.config).filter(([key]) => !(kind === 'mcps' ? ['url', 'authToken', 'allowedTools'] : kind === 'skills' ? ['prompt', 'content'] : ['content']).includes(key)))} /></details>}
        </div>
        <Form.Item name="enabled" label={tr('启用状态')} valuePropName="checked"><Switch checkedChildren={tr('启用')} unCheckedChildren={tr('停用')} /></Form.Item>
      </Form>
    </Drawer>
  </div>;
}

function logFieldValue(row: ConversationLog, key: string): unknown {
  const direct = (row as unknown as JsonObject)[key];
  if (direct !== undefined) return direct;
  let value: unknown = row.details;
  for (const part of key.replace(/^details\./, '').split('.')) {
    if (!value || typeof value !== 'object') return undefined;
    value = (value as JsonObject)[part];
  }
  return value;
}

function logErrorText(row: ConversationLog): string {
  const details = row.details ?? {};
  const value = details.error ?? details.message ?? details.detail;
  if (typeof value === 'string') return value;
  if (value !== undefined) return JSON.stringify(value);
  return '';
}

function logErrorCode(row: ConversationLog): string | undefined {
  const details = row.details ?? {};
  for (const key of ['errorCode', 'code', 'statusCode', 'httpStatus']) {
    const value = details[key];
    if (typeof value === 'number' || typeof value === 'string' && value.trim()) return String(value).trim();
  }
  return /(?:^|\D)([1-5]\d{2})(?:\D|$)/.exec(logErrorText(row))?.[1];
}

function CopyId({ value, label }: { value?: string; label: string }) {
  const { tr } = useI18n();
  const { message } = AntApp.useApp();
  if (!value) return <span className="muted">—</span>;
  const short = value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      message.success(tr('已复制'));
    } catch {
      message.error(tr('复制失败，请手动选择文本'));
    }
  };
  return <span className="copy-id"><Tooltip title={<span className="table-mono">{value}</span>}><span className="copy-id-short">{short}</span></Tooltip><Tooltip title={tr('复制 openid')}><Button type="text" size="small" icon={<CopyOutlined />} aria-label={`${tr('复制')} ${label}`} onClick={() => void copy()} /></Tooltip></span>;
}

const SCHEDULE_ACTION_LABELS: Record<ScheduleRecord['config']['action'], string> = {
  message: '固定消息',
  prompt: 'AI 提示词',
  command: '聊天命令',
  extension: '扩展插件',
};

const COMMON_TIMEZONES = ['UTC', 'Asia/Shanghai', 'Asia/Tokyo', 'Asia/Singapore', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Australia/Sydney'];

const CRON_MODE_LABELS: Record<CronBuilderMode, string> = {
  'interval-minutes': '每隔 N 分钟',
  'interval-hours': '每隔 N 小时',
  daily: '每天固定时间',
  weekly: '每周固定时间',
  monthly: '每月固定日期',
  custom: '自定义 Cron',
};

const WEEKDAY_OPTIONS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'].map((label, value) => ({ value, label }));

const SEARCH_ENGINE_OPTIONS = [
  { value: 'auto', label: '自动（新闻走 Google News，其余 DuckDuckGo / 百度 / Bing）' },
  { value: 'google_news', label: 'Google 新闻 RSS（免费，适合今日新闻）' },
  { value: 'news_feed', label: '国内新闻 RSS（中新网，Google 新闻失败时兜底）' },
  { value: 'duckduckgo', label: 'DuckDuckGo（免费）' },
  { value: 'baidu', label: '百度（免费）' },
  { value: 'bing', label: 'Bing（有 API Key 时走官方 API）' },
  { value: 'brave', label: 'Brave Search（需要 API Key）' },
  { value: 'tavily', label: 'Tavily（需要 API Key）' },
  { value: 'serper', label: 'Serper / Google（需要 API Key）' },
  { value: 'google', label: 'Google Custom Search（需要 API Key + CX）' },
  { value: 'searxng', label: 'SearXNG（自建，需要 Base URL）' },
];

const EXTENSION_JS_SAMPLE = [
  'const name = ctx.event.userName || ctx.event.userId;',
  'ctx.reply(`你好，${name}！`);',
  'ctx.reply(`收到：${ctx.args || ctx.event.text}`);',
  '',
  '// 也可以直接 return 字符串或字符串数组，返回值会被当作回复。',
].join('\n');

const EXTENSION_WEBHOOK_SAMPLE = [
  'POST https://example.com/plugin',
  'Content-Type: application/json',
  '',
  '{',
  '  "event": { "source": "command", "command": "ping", "args": "hello", "text": "/ping hello",',
  '             "accountId": "...", "groupId": "...", "groupName": "测试群",',
  '             "userId": "...", "userName": "Pika", "conversationType": "group", "at": 1760000000000 },',
  '  "extension": { "id": "...", "name": "Ping" },',
  '  "post_type": "message", "message_type": "group", "raw_message": "/ping hello",',
  '  "user_id": "...", "group_id": "...", "self_id": "..."',
  '}',
  '',
  '// 任选一种响应：',
  '{ "reply": "pong" }',
  '{ "replies": ["pong", "第二行"] }',
  'pong',
].join('\n');

function SchedulesPage({ data, groups, extensions, onRefresh, onError }: {
  data: ScheduleRecord[]; groups: GroupRecord[]; extensions: ExtensionRecord[]; onRefresh: () => void; onError: (error: unknown) => void;
}) {
  const { message } = AntApp.useApp();
  const { language, tr } = useI18n();
  const drawer = useDrawer();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState('');
  const [runningDue, setRunningDue] = useState(false);
  const [cronMode, setCronMode] = useState<CronBuilderMode>('daily');
  const [cronOptions, setCronOptions] = useState<CronBuilderOptions>({ ...CRON_BUILDER_DEFAULTS, hour: 9 });
  const editing = data.find((item) => item.id === drawer.editingId);
  const action = Form.useWatch('config.action', { form, preserve: true }) as ScheduleRecord['config']['action'] | undefined;
  const cronValue = Form.useWatch('config.cron', { form, preserve: true }) as string | undefined;
  const applyCronBuilder = (mode: Exclude<CronBuilderMode, 'custom'>, options: CronBuilderOptions) => {
    setCronOptions(options);
    form.setFieldValue(['config', 'cron'], buildCron(mode, options));
  };
  const changeCronMode = (mode: CronBuilderMode) => {
    setCronMode(mode);
    if (mode !== 'custom') applyCronBuilder(mode, cronOptions);
  };
  const changeCronOption = (key: keyof CronBuilderOptions, value: number | null) => {
    if (cronMode === 'custom' || value === null) return;
    applyCronBuilder(cronMode, { ...cronOptions, [key]: value });
  };
  const groupName = (groupId: string) => {
    const group = groups.find((item) => item.id === groupId);
    return group ? `${group.name || group.externalId} · ${group.conversationType === 'private' ? '私聊' : '群聊'}` : '—';
  };
  useEffect(() => {
    if (!drawer.open) return;
    form.resetFields();
    const builder = editing ? parseCronBuilder(editing.config.cron) : { mode: 'daily' as const, options: { ...CRON_BUILDER_DEFAULTS, hour: 9 } };
    setCronMode(builder?.mode ?? 'custom');
    setCronOptions(builder?.options ?? { ...CRON_BUILDER_DEFAULTS, hour: 9 });
    form.setFieldsValue({
      name: editing?.name ?? '',
      description: editing?.description ?? '',
      enabled: editing?.enabled ?? true,
      config: editing?.config ?? {
        cron: '0 9 * * *', timezone: 'Asia/Shanghai', groupId: groups.find((group) => group.enabled)?.id ?? '',
        action: 'message', content: '', extensionId: undefined,
      },
    });
  }, [drawer.open, editing, form, groups]);
  const save = async (values: Record<string, unknown>) => {
    setSaving(true);
    try {
      const config = values.config as ScheduleRecord['config'];
      await api.saveSchedule({
        name: String(values.name ?? ''), description: String(values.description ?? ''),
        enabled: Boolean(values.enabled), config: { ...config, content: String(config.content ?? '') },
      }, editing?.id);
      drawer.close(); onRefresh();
    } catch (reason) { onError(reason); }
    finally { setSaving(false); }
  };
  const runNow = async (row: ScheduleRecord) => {
    setRunning(row.id);
    try {
      const result = await api.runSchedule(row.id);
      if (result.status === 'error') message.error(result.error || tr('定时任务执行失败'));
      else message.success(tr('定时任务已执行'));
      onRefresh();
    } catch (reason) { onError(reason); }
    finally { setRunning(''); }
  };
  const runDue = async () => {
    setRunningDue(true);
    try {
      const result = await api.runDueSchedules();
      message.success(`${tr('已检查到期任务')}：${result.ran}`);
      onRefresh();
    } catch (reason) { onError(reason); }
    finally { setRunningDue(false); }
  };
  const columns: TableColumnsType<ScheduleRecord> = [
    { title: tr('任务名称'), key: 'name', render: (_, row) => <div className="table-identity"><span className="identity-icon"><ClockCircleOutlined /></span><span><strong>{row.name}</strong><small>{row.description || row.id}</small></span></div> },
    { title: tr('目标会话'), key: 'target', render: (_, row) => <span className="table-mono">{groupName(row.config.groupId)}</span> },
    { title: tr('计划'), key: 'cron', render: (_, row) => <div className="table-identity"><span><strong>{describeCron(row.config.cron)}</strong><small>{row.config.cron} · {row.config.timezone}</small></span></div> },
    { title: tr('动作'), key: 'action', render: (_, row) => <Tag bordered={false}>{tr(SCHEDULE_ACTION_LABELS[row.config.action] ?? row.config.action)}</Tag> },
    { title: tr('下次运行'), dataIndex: 'nextRunAt', key: 'nextRunAt', render: (value: string) => prettyDate(value, language) },
    { title: tr('最近结果'), key: 'last', render: (_, row) => <span className="table-mono">{row.lastStatus ? `${row.lastStatus === 'success' ? tr('成功') : row.lastStatus === 'error' ? tr('失败') : tr('跳过')} · ${prettyDate(row.lastRunAt, language)}` : '—'}</span> },
    { title: tr('状态'), dataIndex: 'enabled', key: 'enabled', render: (enabled: boolean) => <StatusTag enabled={enabled} /> },
    { title: '', key: 'actions', align: 'right', render: (_, row) => <Space>
      <Tooltip title={tr('立即运行')}><Button aria-label={`${tr('立即运行')} ${row.name}`} size="small" loading={running === row.id} icon={<ThunderboltOutlined />} onClick={() => void runNow(row)} /></Tooltip>
      <Tooltip title={tr('编辑')}><Button aria-label={`${tr('编辑')} ${row.name}`} size="small" icon={<EditOutlined />} onClick={() => drawer.edit(row.id)} /></Tooltip>
      <Switch checked={row.enabled} aria-label={`${row.name} ${tr('启用状态')}`} onChange={(enabled) => void api.saveSchedule({ name: row.name, enabled }, row.id).then(onRefresh).catch(onError)} />
      <Popconfirm title={`${tr('删除定时任务')}“${row.name}”？`} okText={tr('删除')} cancelText={tr('取消')} onConfirm={() => void api.deleteSchedule(row.id).then(onRefresh).catch(onError)}><Button aria-label={`${tr('删除')} ${row.name}`} danger size="small" icon={<DeleteOutlined />} /></Popconfirm>
    </Space> },
  ];
  return <div className="tab-panel">
    <PageToolbar count={data.length} noun="SCHEDULED JOBS" action={tr('新增定时任务')} onCreate={() => drawer.edit()} extra={<Button loading={runningDue} onClick={() => void runDue()}>{tr('检查到期任务')}</Button>} />
    <Alert className="action-alert" type="info" showIcon message={tr('可用快捷设置选择每隔几分钟/几小时、每天、每周或每月；定时器最小粒度为 1 分钟，不支持秒级。Cron 按所选时区计算。')} />
    {data.length ? <Table<ScheduleRecord> rowKey="id" columns={columns} dataSource={data} pagination={{ pageSize: 8, showSizeChanger: false }} scroll={{ x: 1100 }} className="data-table" /> : <EmptyTable title={tr('还没有定时任务')} description={tr('创建按 Cron 运行的固定消息、AI 提示词、命令或插件。')} onCreate={() => drawer.edit()} action={tr('创建定时任务')} />}
    <Drawer title={<DrawerTitle label="SCHEDULE" title={`${editing ? tr('编辑定时任务') : tr('新增定时任务')}`} />} width={620} open={drawer.open} onClose={drawer.close} destroyOnClose footer={<div className="drawer-footer"><Button onClick={drawer.close}>{tr('取消')}</Button><Button type="primary" loading={saving} onClick={() => form.submit()}>{tr('保存任务')}</Button></div>}>
      <Form form={form} layout="vertical" requiredMark={false} onFinish={save}>
        <Form.Item name="name" label={tr('任务名称')} rules={[{ required: true, message: tr('请输入名称') }]}><Input placeholder={tr('例如：每日早报')} /></Form.Item>
        <Form.Item name="description" label={tr('任务说明')}><Input.TextArea rows={2} placeholder={tr('说明该任务的用途')} /></Form.Item>
        <Form.Item name={['config', 'groupId']} label={tr('目标会话')} rules={[{ required: true, message: tr('请选择目标会话') }]}><Select showSearch optionFilterProp="label" options={groups.map((group) => ({ value: group.id, label: `${group.name || group.externalId} · ${group.conversationType === 'private' ? '私聊' : '群聊'}${group.enabled ? '' : ' · 已停用'}` }))} /></Form.Item>
        <Form.Item label={tr('快捷设置')} extra={tr('选择常用节奏后会自动生成 Cron；需要更复杂的规则时切换到自定义。')}>
          <Select value={cronMode} onChange={(value) => changeCronMode(value as CronBuilderMode)} options={(Object.keys(CRON_MODE_LABELS) as CronBuilderMode[]).map((mode) => ({ value: mode, label: tr(CRON_MODE_LABELS[mode]) }))} />
        </Form.Item>
        {(cronMode === 'interval-minutes' || cronMode === 'interval-hours') && <Form.Item label={tr('间隔')}>
          <InputNumber min={1} max={cronMode === 'interval-minutes' ? 59 : 23} value={cronOptions.interval}
            onChange={(value) => changeCronOption('interval', value)} addonAfter={cronMode === 'interval-minutes' ? tr('分钟') : tr('小时')} className="full-width" />
        </Form.Item>}
        {cronMode === 'weekly' && <div className="form-grid three-cols">
          <Form.Item label={tr('星期')}><Select value={cronOptions.weekday} onChange={(value) => changeCronOption('weekday', value)} options={WEEKDAY_OPTIONS} /></Form.Item>
          <Form.Item label={tr('小时')}><InputNumber min={0} max={23} value={cronOptions.hour} onChange={(value) => changeCronOption('hour', value)} className="full-width" /></Form.Item>
          <Form.Item label={tr('分钟')}><InputNumber min={0} max={59} value={cronOptions.minute} onChange={(value) => changeCronOption('minute', value)} className="full-width" /></Form.Item>
        </div>}
        {cronMode === 'monthly' && <div className="form-grid three-cols">
          <Form.Item label={tr('日期')}><InputNumber min={1} max={28} value={cronOptions.day} onChange={(value) => changeCronOption('day', value)} addonAfter={tr('日')} className="full-width" /></Form.Item>
          <Form.Item label={tr('小时')}><InputNumber min={0} max={23} value={cronOptions.hour} onChange={(value) => changeCronOption('hour', value)} className="full-width" /></Form.Item>
          <Form.Item label={tr('分钟')}><InputNumber min={0} max={59} value={cronOptions.minute} onChange={(value) => changeCronOption('minute', value)} className="full-width" /></Form.Item>
        </div>}
        {cronMode === 'daily' && <div className="form-grid two-cols">
          <Form.Item label={tr('小时')}><InputNumber min={0} max={23} value={cronOptions.hour} onChange={(value) => changeCronOption('hour', value)} className="full-width" /></Form.Item>
          <Form.Item label={tr('分钟')}><InputNumber min={0} max={59} value={cronOptions.minute} onChange={(value) => changeCronOption('minute', value)} className="full-width" /></Form.Item>
        </div>}
        {cronMode !== 'custom' && <p className="form-note">{tr('生成表达式')}：<code>{cronValue || buildCron(cronMode, cronOptions)}</code> · {describeCron(cronValue || buildCron(cronMode, cronOptions))}</p>}
        <div className="form-grid two-cols">
          <Form.Item name={['config', 'cron']} label={tr('Cron 表达式')} rules={[{ required: true, message: tr('请输入 Cron 表达式') }]}
            extra={cronMode === 'custom' ? tr('格式：分 时 日 月 周，例如 0 9 * * *。') : tr('由上方快捷设置生成；切换为自定义后可手动修改。')}>
            <Input readOnly={cronMode !== 'custom'} placeholder="0 9 * * *" />
          </Form.Item>
          <Form.Item name={['config', 'timezone']} label={tr('时区')} rules={[{ required: true }]}><Select showSearch options={COMMON_TIMEZONES.map((zone) => ({ value: zone, label: zone }))} /></Form.Item>
        </div>
        <Form.Item name={['config', 'action']} label={tr('执行动作')}><Select options={(Object.keys(SCHEDULE_ACTION_LABELS) as Array<ScheduleRecord['config']['action']>).map((value) => ({ value, label: tr(SCHEDULE_ACTION_LABELS[value]) }))} /></Form.Item>
        {(action ?? 'message') === 'extension' && <Form.Item name={['config', 'extensionId']} label={tr('扩展插件')} rules={[{ required: true, message: tr('请选择插件') }]}><Select options={extensions.map((item) => ({ value: item.id, label: `${item.name} · ${item.config.engine}` }))} /></Form.Item>}
        <Form.Item name={['config', 'content']} label={(action ?? 'message') === 'message' ? tr('消息内容') : (action ?? 'message') === 'prompt' ? tr('AI 提示词') : (action ?? 'message') === 'command' ? tr('聊天命令') : tr('传给插件的文本')}
          extra={(action ?? 'message') === 'message' ? tr('支持 {name} 与 {time} 占位符。') : (action ?? 'message') === 'command' ? tr('例如 /status 或 /help。') : (action ?? 'message') === 'prompt' ? tr('到点后会作为计划唤醒交给当前会话的 AI 处理，可使用已授权工具。') : tr('会作为 ctx.args / ctx.event.text 传给插件。')}>
          <Input.TextArea rows={4} placeholder={(action ?? 'message') === 'command' ? '/status' : tr('输入内容')} />
        </Form.Item>
        <Form.Item name="enabled" label={tr('启用状态')} valuePropName="checked"><Switch checkedChildren={tr('启用')} unCheckedChildren={tr('停用')} /></Form.Item>
      </Form>
    </Drawer>
  </div>;
}

function CommandsPage({ data, extensions, onRefresh, onError }: {
  data: CommandRecord[]; extensions: ExtensionRecord[]; onRefresh: () => void; onError: (error: unknown) => void;
}) {
  const { language, tr } = useI18n();
  const drawer = useDrawer();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const editing = data.find((item) => item.id === drawer.editingId);
  const action = Form.useWatch('config.action', { form, preserve: true }) as CommandRecord['config']['action'] | undefined;
  useEffect(() => {
    if (!drawer.open) return;
    form.resetFields();
    form.setFieldsValue({
      name: editing?.name ?? '',
      description: editing?.description ?? '',
      enabled: editing?.enabled ?? true,
      config: editing?.config ?? { trigger: '', aliases: [], action: 'prompt', permission: 'everyone', prompt: '', extensionId: undefined, argsHint: '' },
    });
  }, [drawer.open, editing, form]);
  const save = async (values: Record<string, unknown>) => {
    setSaving(true);
    try {
      const config = values.config as CommandRecord['config'];
      await api.saveCommand({
        name: String(values.name ?? ''), description: String(values.description ?? ''), enabled: Boolean(values.enabled),
        config: { ...config, aliases: (config.aliases ?? []).filter(Boolean) },
      }, editing?.id);
      drawer.close(); onRefresh();
    } catch (reason) { onError(reason); }
    finally { setSaving(false); }
  };
  const columns: TableColumnsType<CommandRecord> = [
    { title: tr('命令'), key: 'trigger', render: (_, row) => <div className="table-identity"><span className="identity-icon"><CodeOutlined /></span><span><strong>/{row.config.trigger}</strong><small>{row.name} · {row.config.aliases?.length ? row.config.aliases.map((alias) => `/${alias}`).join(' ') : row.config.argsHint || '—'}</small></span></div> },
    { title: tr('类型'), key: 'action', render: (_, row) => <Tag bordered={false}>{row.config.action === 'prompt' ? tr('提示词') : tr('插件')}</Tag> },
    { title: tr('权限'), key: 'permission', render: (_, row) => <span className="table-mono">{row.config.permission === 'owner' ? tr('仅管理员') : tr('所有人')}</span> },
    { title: tr('状态'), dataIndex: 'enabled', key: 'enabled', render: (enabled: boolean) => <StatusTag enabled={enabled} /> },
    { title: tr('更新于'), dataIndex: 'updatedAt', key: 'updatedAt', render: (value: string) => prettyDate(value, language) },
    { title: '', key: 'actions', align: 'right', render: (_, row) => <Space><Tooltip title={tr('编辑')}><Button aria-label={`${tr('编辑')} ${row.name}`} size="small" icon={<EditOutlined />} onClick={() => drawer.edit(row.id)} /></Tooltip><Switch checked={row.enabled} aria-label={`${row.name} ${tr('启用状态')}`} onChange={(enabled) => void api.saveCommand({ name: row.name, enabled }, row.id).then(onRefresh).catch(onError)} /><Popconfirm title={`${tr('删除命令')}“/${row.config.trigger}”？`} okText={tr('删除')} cancelText={tr('取消')} onConfirm={() => void api.deleteCommand(row.id).then(onRefresh).catch(onError)}><Button aria-label={`${tr('删除')} ${row.name}`} danger size="small" icon={<DeleteOutlined />} /></Popconfirm></Space> },
  ];
  const builtinColumns: TableColumnsType<(typeof BUILTIN_CHAT_COMMANDS)[number]> = [
    { title: tr('命令'), key: 'usage', render: (_, row) => <span className="table-mono">{row.usage}</span> },
    { title: tr('说明'), key: 'description', render: (_, row) => <span>{tr(row.description.zh)}</span> },
    { title: tr('权限'), key: 'owner', render: (_, row) => <span className="table-mono">{row.ownerOnly ? tr('仅管理员') : tr('所有人')}</span> },
    { title: tr('来源'), key: 'source', render: () => <Tag bordered={false}>{tr('内置')}</Tag> },
  ];
  return <div className="tab-panel">
    <PageToolbar count={data.length} noun="CUSTOM COMMANDS" action={tr('新增命令')} onCreate={() => drawer.edit()} />
    <h2 className="form-section-heading"><span>{tr('内置命令')}</span><small>{BUILTIN_CHAT_COMMANDS.length} BUILT-IN</small></h2>
    <Table rowKey="name" columns={builtinColumns} dataSource={BUILTIN_CHAT_COMMANDS} pagination={false} size="small" scroll={{ x: 720 }} className="data-table" />
    <h2 className="form-section-heading"><span>{tr('自定义命令')}</span><small>{data.length} CUSTOM</small></h2>
    {data.length ? <Table<CommandRecord> rowKey="id" columns={columns} dataSource={data} pagination={{ pageSize: 8, showSizeChanger: false }} scroll={{ x: 900 }} className="data-table" /> : <EmptyTable title={tr('还没有自定义命令')} description={tr('添加提示词命令让 AI 回答或执行操作，或添加插件命令运行自定义逻辑。')} onCreate={() => drawer.edit()} action={tr('创建命令')} />}
    <Drawer title={<DrawerTitle label="COMMAND" title={`${editing ? tr('编辑命令') : tr('新增命令')}`} />} width={620} open={drawer.open} onClose={drawer.close} destroyOnClose footer={<div className="drawer-footer"><Button onClick={drawer.close}>{tr('取消')}</Button><Button type="primary" loading={saving} onClick={() => form.submit()}>{tr('保存命令')}</Button></div>}>
      <Form form={form} layout="vertical" requiredMark={false} onFinish={save}>
        <Form.Item name="name" label={tr('命令名称')} rules={[{ required: true, message: tr('请输入名称') }]}><Input placeholder={tr('例如：群规查询')} /></Form.Item>
        <Form.Item name="description" label={tr('命令说明')}><Input.TextArea rows={2} /></Form.Item>
        <div className="form-grid two-cols">
          <Form.Item name={['config', 'trigger']} label={tr('触发词')} rules={[{ required: true, message: tr('请输入触发词') }]} extra={tr('不需要输入斜杠，例如 status 对应 /status。')}><Input placeholder="status" /></Form.Item>
          <Form.Item name={['config', 'aliases']} label={tr('别名')}><Select mode="tags" tokenSeparators={[',']} placeholder={tr('可选，最多 5 个')} /></Form.Item>
        </div>
        <div className="form-grid two-cols">
          <Form.Item name={['config', 'action']} label={tr('命令类型')}><Select options={[{ value: 'prompt', label: tr('提示词 / 交给 AI') }, { value: 'extension', label: tr('调用扩展插件') }]} /></Form.Item>
          <Form.Item name={['config', 'permission']} label={tr('使用权限')}><Select options={[{ value: 'everyone', label: tr('所有人') }, { value: 'owner', label: tr('仅管理员') }]} /></Form.Item>
        </div>
        {(action ?? 'prompt') === 'extension' ? <Form.Item name={['config', 'extensionId']} label={tr('扩展插件')} rules={[{ required: true, message: tr('请选择插件') }]}><Select options={extensions.map((item) => ({ value: item.id, label: `${item.name} · ${item.config.engine}` }))} /></Form.Item>
          : <Form.Item name={['config', 'prompt']} label={tr('提示词')} rules={[{ required: true, message: tr('请输入提示词') }]} extra={tr('可用占位符：{args}、{user}、{userName}、{group}、{groupName}、{time}。AI 会按提示词回答，并可调用已授权工具执行操作。')}><Input.TextArea rows={6} placeholder={tr('请根据用户输入 {args} 回答或执行操作。')} /></Form.Item>}
        <Form.Item name={['config', 'argsHint']} label={tr('参数提示')}><Input placeholder={tr('例如：关键词')} /></Form.Item>
        <Form.Item name="enabled" label={tr('启用状态')} valuePropName="checked"><Switch checkedChildren={tr('启用')} unCheckedChildren={tr('停用')} /></Form.Item>
      </Form>
    </Drawer>
  </div>;
}

function ExtensionsPanel({ data, onRefresh, onError }: { data: ExtensionRecord[]; onRefresh: () => void; onError: (error: unknown) => void }) {
  const { language, tr } = useI18n();
  const drawer = useDrawer();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const editing = data.find((item) => item.id === drawer.editingId);
  const engine = Form.useWatch('config.engine', { form, preserve: true }) as ExtensionRecord['config']['engine'] | undefined;
  const trigger = Form.useWatch('config.trigger', { form, preserve: true }) as ExtensionRecord['config']['trigger'] | undefined;
  useEffect(() => {
    if (!drawer.open) return;
    form.resetFields();
    form.setFieldsValue({
      name: editing?.name ?? '', description: editing?.description ?? '', enabled: editing?.enabled ?? true,
      config: editing?.config ?? { engine: 'webhook', webhookUrl: '', authToken: '', source: '', timeoutMs: 5000, trigger: 'manual', pattern: '', stopOnReply: false, permission: 'everyone' },
    });
  }, [drawer.open, editing, form]);
  const save = async (values: Record<string, unknown>) => {
    setSaving(true);
    try {
      const config = values.config as ExtensionRecord['config'];
      await api.saveExtension({
        name: String(values.name ?? ''), description: String(values.description ?? ''), enabled: Boolean(values.enabled), config,
      }, editing?.id);
      drawer.close(); onRefresh();
    } catch (reason) { onError(reason); }
    finally { setSaving(false); }
  };
  const columns: TableColumnsType<ExtensionRecord> = [
    { title: tr('插件名称'), key: 'name', render: (_, row) => <div className="table-identity"><span className="identity-icon"><CodeOutlined /></span><span><strong>{row.name}</strong><small>{row.description || row.id}</small></span></div> },
    { title: tr('引擎'), key: 'engine', render: (_, row) => <Tag bordered={false}>{row.config.engine === 'javascript' ? 'JavaScript' : 'HTTP Webhook'}</Tag> },
    { title: tr('触发'), key: 'trigger', render: (_, row) => <span className="table-mono">{row.config.trigger === 'message' ? tr('每条消息') : row.config.trigger === 'regex' ? `/${row.config.pattern ?? ''}/` : tr('仅命令/定时')}</span> },
    { title: tr('状态'), dataIndex: 'enabled', key: 'enabled', render: (enabled: boolean) => <StatusTag enabled={enabled} /> },
    { title: tr('更新于'), dataIndex: 'updatedAt', key: 'updatedAt', render: (value: string) => prettyDate(value, language) },
    { title: '', key: 'actions', align: 'right', render: (_, row) => <Space><Tooltip title={tr('编辑')}><Button aria-label={`${tr('编辑')} ${row.name}`} size="small" icon={<EditOutlined />} onClick={() => drawer.edit(row.id)} /></Tooltip><Switch checked={row.enabled} aria-label={`${row.name} ${tr('启用状态')}`} onChange={(enabled) => void api.saveExtension({ name: row.name, enabled }, row.id).then(onRefresh).catch(onError)} /><Popconfirm title={`${tr('删除插件')}“${row.name}”？`} description={tr('仍被命令或定时任务引用的插件无法删除。')} okText={tr('删除')} cancelText={tr('取消')} onConfirm={() => void api.deleteExtension(row.id).then(onRefresh).catch(onError)}><Button aria-label={`${tr('删除')} ${row.name}`} danger size="small" icon={<DeleteOutlined />} /></Popconfirm></Space> },
  ];
  return <div className="tab-panel">
    <PageToolbar count={data.length} noun="EXTENSIONS" action={tr('新增插件')} onCreate={() => drawer.edit()} />
    <Alert className="action-alert" type="info" showIcon message={tr('HTTP Webhook 插件在所有部署可用；JavaScript 插件在 Node 运行时可用，Cloudflare 需 Workers Paid 的 Dynamic Workers 绑定。')} />
    <Collapse className="extension-help" items={[
      { key: 'steps', label: tr('插件如何使用'), children: <ol className="help-list">
        <li>{tr('新建插件：选择 HTTP Webhook 或 JavaScript，设置触发方式和权限。')}</li>
        <li>{tr('命令触发：到「命令管理」新增命令，类型选「调用扩展插件」；消息触发：把触发方式设为「每条 @ 消息」或「正则匹配」。')}</li>
        <li>{tr('定时触发：到「定时任务」把执行动作设为「扩展插件」。')}</li>
        <li>{tr('插件不需要身份策略授权；它由命令、消息或定时任务直接调用。')}</li>
      </ol> },
      { key: 'javascript', label: tr('JavaScript 插件怎么写'), children: <div className="help-block">
        <p>{tr('填写函数体，不需要写 function 或 export。可用 ctx.args、ctx.command、ctx.event、ctx.state、ctx.reply()、ctx.send()、ctx.log()、ctx.now、ctx.random；Node 运行时还可用 await ctx.fetch(url)。返回字符串或字符串数组也会作为回复。')}</p>
        <pre className="code-block">{EXTENSION_JS_SAMPLE}</pre>
        <p className="form-note">{tr('当前 Cloudflare 生产环境不支持动态执行 JS；需要 JS 插件时请部署到 Node，或升级 Workers Paid 并启用 PLUGIN_LOADER。')}</p>
      </div> },
      { key: 'webhook', label: tr('HTTP Webhook 与 NapCat / Koishi'), children: <div className="help-block">
        <p>{tr('Webhook 插件就是一个 HTTPS 服务：平台把事件 POST 过去，服务返回要发送的文本。请求同时带有 OneBot 风格字段，方便已有机器人服务复用。')}</p>
        <pre className="code-block">{EXTENSION_WEBHOOK_SAMPLE}</pre>
        <p>{tr('NapCat 是 OneBot 11 实现，Koishi 插件运行在 Koishi 自己的运行时里，二者都不能直接导入本平台。可行做法是让它们继续独立运行，再写一个很小的 HTTPS 适配层：接收本平台的 event，转换成 OneBot/Koishi 的调用，把结果放进 replies 返回。')}</p>
        <p className="form-note">{tr('适配层示例：Node/Express 接收 /plugin，读取 req.body.event.text，调用你的机器人服务，然后 res.json({ replies: [...] })。平台会拒绝内网和 localhost 地址，所以适配层需要部署在公网 HTTPS。')}</p>
      </div> },
    ]} />
    {data.length ? <Table<ExtensionRecord> rowKey="id" columns={columns} dataSource={data} pagination={{ pageSize: 8, showSizeChanger: false }} scroll={{ x: 900 }} className="data-table" /> : <EmptyTable title={tr('还没有扩展插件')} description={tr('用 HTTP Webhook 接收群聊事件，或用 JavaScript 编写本地逻辑。')} onCreate={() => drawer.edit()} action={tr('创建插件')} />}
    <Drawer title={<DrawerTitle label="EXTENSION" title={`${editing ? tr('编辑插件') : tr('新增插件')}`} />} width={680} open={drawer.open} onClose={drawer.close} destroyOnClose footer={<div className="drawer-footer"><Button onClick={drawer.close}>{tr('取消')}</Button><Button type="primary" loading={saving} onClick={() => form.submit()}>{tr('保存插件')}</Button></div>}>
      <Form form={form} layout="vertical" requiredMark={false} onFinish={save}>
        <Form.Item name="name" label={tr('插件名称')} rules={[{ required: true, message: tr('请输入名称') }]}><Input placeholder={tr('例如：签到助手')} /></Form.Item>
        <Form.Item name="description" label={tr('插件说明')}><Input.TextArea rows={2} /></Form.Item>
        <Form.Item name={['config', 'engine']} label={tr('运行引擎')}><Select options={[{ value: 'webhook', label: tr('HTTP Webhook（推荐，全平台可用）') }, { value: 'javascript', label: tr('JavaScript（Node 或 Dynamic Workers）') }]} /></Form.Item>
        <div className="form-grid two-cols">
          <Form.Item name={['config', 'trigger']} label={tr('触发方式')}><Select options={[{ value: 'manual', label: tr('仅命令/定时任务') }, { value: 'message', label: tr('每条 @ 消息') }, { value: 'regex', label: tr('正则匹配') }]} /></Form.Item>
          <Form.Item name={['config', 'permission']} label={tr('触发权限')}><Select options={[{ value: 'everyone', label: tr('所有人') }, { value: 'owner', label: tr('仅管理员') }]} /></Form.Item>
        </div>
        {(trigger ?? 'manual') === 'regex' && <Form.Item name={['config', 'pattern']} label={tr('正则表达式')} rules={[{ required: true, message: tr('请输入正则表达式') }]} extra={tr('对消息文本进行不区分大小写的匹配。')}><Input placeholder={tr('例如：^签到')} /></Form.Item>}
        {(trigger ?? 'manual') !== 'manual' && <Form.Item name={['config', 'stopOnReply']} label={tr('有回复时停止后续处理')} valuePropName="checked"><Switch /></Form.Item>}
        {(engine ?? 'webhook') === 'webhook' ? <>
          <Form.Item name={['config', 'webhookUrl']} label={tr('Webhook 地址')} rules={[{ required: true, message: tr('请输入 HTTPS 地址') }]} extra={tr('收到命令或定时任务时，平台会 POST JSON：{ event, extension }。响应可返回 { reply }、{ replies: [] } 或纯文本。')}><Input placeholder="https://example.com/plugin" /></Form.Item>
          <Form.Item name={['config', 'authToken']} label={tr('鉴权令牌')} extra={tr('可选，作为 Authorization: Bearer 发送；保存后不再回显。')}><Input.Password placeholder={tr('可选')} autoComplete="new-password" /></Form.Item>
        </> : <>
          <Alert className="action-alert" type="warning" showIcon message={tr('JavaScript 插件需要 Node 运行时，或 Cloudflare Workers Paid 的 Dynamic Workers（PLUGIN_LOADER）绑定；否则会返回明确的不可用错误。')} />
          <div className="form-note extension-sample-row"><span>{tr('不确定怎么写？可以先填入示例再修改。')}</span><Button size="small" onClick={() => form.setFieldValue(['config', 'source'], EXTENSION_JS_SAMPLE)}>{tr('填入示例')}</Button></div>
          <Form.Item name={['config', 'source']} label="JavaScript" rules={[{ required: true, message: tr('请输入 JavaScript') }]} extra={tr('函数体可直接使用 ctx：ctx.args、ctx.event、ctx.reply(text)、ctx.fetch(url)、ctx.log()。')}><Input.TextArea rows={12} className="code-input" placeholder={"ctx.reply(`你好，${ctx.args || '世界'}`);"} /></Form.Item>
        </>}
        <Form.Item name={['config', 'timeoutMs']} label={tr('超时（毫秒）')}><InputNumber min={1000} max={15000} step={500} className="full-width" /></Form.Item>
        <Form.Item name="enabled" label={tr('启用状态')} valuePropName="checked"><Switch checkedChildren={tr('启用')} unCheckedChildren={tr('停用')} /></Form.Item>
      </Form>
    </Drawer>
  </div>;
}

function LogsPage({ data, total, enabled, plugins, accounts, groups, page, pageSize, onPage, onPageSize, form, onFilter, onCleared }: {
  data: ConversationLog[]; total: number; enabled: boolean | null; plugins: PluginRecord[]; accounts: BotAccountRecord[]; groups: GroupRecord[]; page: number; pageSize: number; onPage: (value: number) => void; onPageSize: (value: number) => void; form: FormInstance<LogFilters>; onFilter: (values: LogFilters) => void; onCleared: () => void;
}) {
  const { language, tr, localized } = useI18n();
  const { message } = AntApp.useApp();
  const [clearing, setClearing] = useState(false);
  const [errorRow, setErrorRow] = useState<ConversationLog | null>(null);
  const clearLogs = async () => {
    setClearing(true);
    try {
      const result = await api.clearLogs();
      message.success(`${tr('已清除日志')}：${result.cleared ?? 0}`);
      onCleared();
    } catch (reason) { message.error(formatError(reason)); }
    finally { setClearing(false); }
  };
  const selectedPluginId = Form.useWatch('pluginId', { form, preserve: true }) as string | undefined;
  const sessionOptions = useMemo(() => {
    const options = new Map<string, string>();
    for (const group of groups) {
      for (const externalId of conversationIdList(group.externalId)) {
        if (options.has(externalId)) continue;
        const account = accounts.find((item) => item.id === group.accountId);
        options.set(externalId, `${account?.name ?? group.accountId} · ${group.name || externalId} · ${group.conversationType === 'private' ? tr('私聊') : tr('群聊')} · ${externalId}`);
      }
    }
    return [...options].map(([value, label]) => ({ value, label }));
  }, [groups, accounts, tr]);
  const rowPlugin = (row: ConversationLog) => plugins.find((item) => item.id === (row.pluginId || accounts.find((account) => account.id === row.accountId)?.pluginId));
  const rowDefinition = (row: ConversationLog) => pluginDefinition(row.pluginType || rowPlugin(row)?.type);
  const selectedDefinition = pluginDefinition(plugins.find((item) => item.id === selectedPluginId)?.type);
  const fields = new Map<string, { key: string; label: { zh: string; en: string } }>();
  for (const definition of selectedDefinition ? [selectedDefinition] : data.map(rowDefinition)) {
    for (const field of definition?.logFields ?? []) fields.set(field.key, field);
  }
  const label = (key: string, fallback: string) => fields.has(key) ? localized(fields.get(key)!.label) : tr(fallback);
  const columns: TableColumnsType<ConversationLog> = [
    { title: label('createdAt', '时间'), dataIndex: 'createdAt', key: 'createdAt', width: 150, render: (value: number) => prettyDate(value, language) },
    { title: label('status', '处理状态'), key: 'status', width: 90, render: (_, row) => <Tag color={row.status === 'error' || row.status === 'failed' ? 'error' : row.status === 'success' || row.status === 'sent' ? 'success' : 'default'}>{row.status ? tr(({ success: '成功', sent: '已发出', received: '已收到', error: '错误', failed: '失败', skipped: '已跳过', rejected: '已拒绝', processing: '处理中', completed: '已完成' } as Record<string, string>)[row.status] ?? row.status) : row.direction === 'in' ? tr('收到') : tr('发出')}</Tag> },
    { title: tr('会话'), key: 'group', width: 130, render: (_, row) => {
      const group = groups.find((item) => item.id === row.groupId);
      return <div className="log-group-cell"><strong>{group?.name || tr('未知会话')}</strong><small>{group?.conversationType === 'private' ? tr('私聊') : tr('群聊')}</small></div>;
    } },
    { title: label('userId', '用户 openid'), dataIndex: 'userId', key: 'userId', width: 125, render: (value: unknown) => <CopyId value={typeof value === 'string' ? value : undefined} label="user openid" /> },
    { title: tr('模型'), key: 'model', width: 110, render: (_, row) => {
      const model = logFieldValue(row, 'details.model');
      if (!model) return <span className="muted">—</span>;
      return <Tooltip title={tr('查看详细')}><span>{String(model).split('/').pop()}</span></Tooltip>;
    } },
    { title: tr('总费用（USD）'), key: 'cost', align: 'right', width: 130, render: (_, row) => {
      const charges = Array.isArray(row.details?.charges) ? row.details.charges as Array<{ cost?: number; model?: string; usage?: unknown; pricingSource?: string; estimated?: boolean }> : [];
      const amount = row.details?.cost;
      if (typeof amount !== 'number') return <span className="muted">—</span>;
      return <Tooltip title={<div className="cost-tooltip">{charges.length ? charges.map((charge, index) => <div key={index}>{charge.model || tr('模型')} · ${Number(charge.cost ?? 0).toFixed(6)} · {charge.pricingSource || tr('来源未提供')}{charge.estimated && ` · ${tr('估算，可能低估')}`}<br />{tr('用量')}：{charge.usage ? JSON.stringify(charge.usage) : '—'}</div>) : <span>{tr('来源未提供')}</span>}</div>}><span className="table-mono">${amount.toFixed(6)}{charges.some((charge) => charge.estimated) && <Tag color="warning">{tr('估算')}</Tag>}</span></Tooltip>;
    } },
    { title: label('content', '收到内容'), dataIndex: 'content', key: 'content', render: (value: unknown) => <div className="log-content"><DetailValue value={value} /></div> },
    { title: label('reply', '发送内容'), key: 'reply', render: (_, row) => <div className="log-content"><DetailValue value={logFieldValue(row, 'details.reply')} /></div> },
    { title: tr('错误'), key: 'error', width: 96, render: (_, row) => {
      const error = logErrorText(row);
      if (!error) return <span className="muted">—</span>;
      const code = logErrorCode(row);
      return <Tooltip title={tr('查看错误详情')}><Button type="text" danger size="small" className="log-error-button" icon={<ExclamationCircleOutlined />} onClick={() => setErrorRow(row)}>{code ? `API ${code}` : tr('错误')}</Button></Tooltip>;
    } },
  ];
  const errorText = errorRow ? logErrorText(errorRow) : '';
  const errorCode = errorRow ? logErrorCode(errorRow) : undefined;
  const errorDetails: JsonObject = errorRow ? {
    ...(errorRow.details ?? {}),
    eventId: errorRow.eventId,
    pluginId: errorRow.pluginId,
    accountId: errorRow.accountId,
    groupId: errorRow.groupId,
    groupExternalId: errorRow.groupExternalId,
    userId: errorRow.userId,
  } : {};
  delete errorDetails.error;
  if (enabled === false) return <section className="logs-disabled"><div className="disabled-icon"><MessageOutlined /></div><div className="eyebrow"><span className="eyebrow-line" /> OBSERVABILITY / DISABLED</div><Title level={2}>{tr('对话日志已关闭')}</Title><Paragraph>{tr('服务端未启用 LOG_RECORD。如需记录对话，请在部署环境启用该配置；现有日志保留策略为 30 天。')}</Paragraph><div className="disabled-meta"><span>LOG_RECORD</span><b>OFF</b><span>RETENTION</span><b>30 DAYS</b></div></section>;
  return <section className="data-page logs-page">
    <div className="log-toolbar"><Form form={form} layout="inline" onFinish={onFilter} className="log-filter-form">
      <Form.Item name="q"><Input allowClear prefix={<MessageOutlined />} placeholder={tr('搜索消息内容或用户 ID')} aria-label={tr('搜索消息内容或用户 ID')} /></Form.Item>
      <Form.Item name="pluginId"><Select allowClear placeholder={tr('全部运行时')} aria-label={tr('全部运行时')} options={plugins.map((item) => ({ label: tr('群聊助手'), value: item.id }))} /></Form.Item>
      <Form.Item name="openid"><Select allowClear showSearch optionFilterProp="label" popupMatchSelectWidth={false} placeholder={tr('选择群聊或私聊')} aria-label={tr('选择群聊或私聊')} options={sessionOptions} notFoundContent={tr('暂无已绑定会话')} /></Form.Item>
      <Form.Item name="from"><Input type="datetime-local" aria-label={tr('开始时间')} /></Form.Item>
      <Form.Item name="to"><Input type="datetime-local" aria-label={tr('结束时间')} /></Form.Item>
      <Form.Item name="accountId"><Select allowClear placeholder={tr('全部账号')} options={accounts.map((item) => ({ label: item.name, value: item.id }))} /></Form.Item>
      <Form.Item name="groupId"><Select allowClear placeholder={tr('全部群聊')} options={groups.map((item) => ({ label: item.name || item.externalId, value: item.id }))} /></Form.Item>
    </Form><Space className="log-actions" size={8} wrap={false}>
      <Button size="small" type="primary" onClick={() => form.submit()}>{tr('应用筛选')}</Button>
      <Button size="small" onClick={() => { form.resetFields(); onFilter({}); }}>{tr('重置')}</Button>
      <Popconfirm title={tr('清除全部对话日志？')} description={tr('将删除所有对话日志记录，且无法恢复。')} okText={tr('清除')} cancelText={tr('取消')} okButtonProps={{ danger: true }} onConfirm={() => void clearLogs()}>
        <Button size="small" danger loading={clearing} disabled={!total} icon={<DeleteOutlined />}>{tr('清除日志')}</Button>
      </Popconfirm>
    </Space></div>
    {data.length ? <><Table<ConversationLog> rowKey="id" columns={columns} dataSource={data} pagination={false} scroll={{ x: 1050 }} className="data-table logs-table" expandable={{ expandedRowRender: (row) => <div className="log-details"><h3>{tr('详细信息')}</h3><DetailFields values={row.details ?? {}} labels={{ model: tr('模型'), providerId: tr('AI供应商'), messages: tr('上下文消息数'), tools: tr('工具数量'), reply: tr('发送内容'), charge: tr('费用'), charges: tr('费用明细') }} /></div> }} /><div className="logs-pagination"><span>{language === 'en' ? `Page ${page} of ${Math.max(1, Math.ceil(total / pageSize))}` : `第 ${page} 页 / 共 ${Math.max(1, Math.ceil(total / pageSize))} 页`} · {total} RECORDS / 30D</span><Pagination current={page} pageSize={pageSize} total={total} showSizeChanger pageSizeOptions={['20', '50', '100']} onChange={(nextPage, nextSize) => { if (nextSize !== pageSize) onPageSize(nextSize); else onPage(nextPage); }} /></div></> : <EmptyTable title={tr('没有匹配的对话记录')} description={tr('尝试调整筛选条件，或确认服务端日志记录已启用。')} />}
    <Modal open={Boolean(errorRow)} title={tr('错误详情')} width={760} onCancel={() => setErrorRow(null)}
      footer={<Space><Button icon={<CopyOutlined />} onClick={() => { void navigator.clipboard.writeText(errorText).then(() => message.success(tr('已复制'))).catch(() => message.error(tr('复制失败，请手动选择文本'))); }}>{tr('复制错误')}</Button><Button type="primary" onClick={() => setErrorRow(null)}>{tr('关闭')}</Button></Space>}>
      {errorRow && <div className="log-error-detail">
        <div className="log-error-code"><span>{tr('错误代码')}</span><Tag color={errorCode ? 'error' : 'default'}>{errorCode ?? tr('未提供')}</Tag><span className="muted">{errorRow.status}</span></div>
        <h3>{tr('错误内容')}</h3>
        <pre className="log-error-message">{errorText || tr('无错误文本')}</pre>
        <h3>{tr('详细信息')}</h3>
        <DetailFields values={errorDetails} labels={{ eventId: tr('事件 ID'), messageId: tr('消息 ID'), pluginId: tr('运行时'), accountId: tr('账号'), groupId: tr('群聊'), groupExternalId: tr('群 openid'), userId: tr('用户 openid'), model: tr('模型'), providerId: tr('AI供应商') }} />
      </div>}
    </Modal>
  </section>;
}

function DrawerTitle({ label, title }: { label: string; title: string }) {
  return <div className="drawer-title"><span>{label}</span><strong>{title}</strong></div>;
}

function PublicStatusPage() {
  const { tr, language, setLanguage } = useI18n();
  const [data, setData] = useState<PublicStatus | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'disabled' | 'error'>('loading');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let active = true;
    api.publicStatus()
      .then((value) => { if (active) { setData(value); setState('ready'); } })
      .catch((reason) => { if (active) setState(reason instanceof ApiError && reason.status === 404 ? 'disabled' : 'error'); });
    const timer = window.setTimeout(() => setTick((value) => value + 1), 60_000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [tick]);
  const number = (value: number) => new Intl.NumberFormat(language === 'en' ? 'en-US' : 'zh-CN').format(value);
  const time = (value: number) => new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'zh-CN', { hour: '2-digit', minute: '2-digit' }).format(value);
  const statusLabel = { operational: tr('运行正常'), degraded: tr('部分异常'), down: tr('服务不可用') };
  const peak = Math.max(1, ...(data?.activity.hours ?? []).map((item) => item.messagesIn + item.repliesOut));
  return (
    <main className="login-shell status-shell">
      <header className="login-header"><a className="brand-link" href="#/"><BrandMark /></a><div className="login-header-actions">
        <Segmented className="language-switch" size="small" value={language} onChange={(value) => setLanguage(value as Language)} options={[{ label: '中', value: 'zh' }, { label: 'EN', value: 'en' }]} aria-label={tr('选择语言')} />
        <ThemeSwitch />
      </div></header>
      <div className="status-layout">
        <div className="eyebrow"><span className="eyebrow-line" /> PUBLIC STATUS</div>
        {state === 'loading' && <div className="status-panel"><Skeleton active paragraph={{ rows: 4 }} /></div>}
        {state === 'disabled' && <div className="status-panel status-empty"><DashboardOutlined /><h1>{tr('监控面板未开放')}</h1><p>{tr('管理员可在管理台「接入模式」中开启。')}</p></div>}
        {state === 'error' && <div className="status-panel status-empty"><ExclamationCircleOutlined /><h1>{tr('暂时无法读取运行状态')}</h1><Button icon={<ReloadOutlined />} onClick={() => { setState('loading'); setTick((value) => value + 1); }}>{tr('重试')}</Button></div>}
        {state === 'ready' && data && <>
          <section className={`status-hero status-${data.status}`}>
            <span className="status-light" aria-hidden="true" />
            <div><h1>{statusLabel[data.status]}</h1><p>{tr('更新于')} {time(data.checkedAt)} · {tr('每分钟自动刷新')}</p></div>
          </section>
          <section className="status-checks">
            <div><span>{tr('数据存储')}</span><strong className={data.storage.ok ? 'is-ok' : 'is-bad'}>{data.storage.ok ? tr('正常') : tr('不可用')}</strong><small>{data.storage.latencyMs} ms</small></div>
            <div><span>{tr('运行平台')}</span><strong>{data.platform.toUpperCase()}</strong><small>{data.apiMethod === 'websocket' ? 'WebSocket' : 'Webhook'}</small></div>
            <div><span>{tr('运行账号')}</span><strong>{number(data.accounts.enabled)}</strong><small>{tr('共')} {number(data.accounts.total)}</small></div>
            <div><span>{tr('启用会话')}</span><strong>{number(data.conversations.enabled)}</strong><small>{tr('共')} {number(data.conversations.total)}</small></div>
            <div><span>{tr('AI供应商')}</span><strong>{number(data.providers.enabled)}</strong><small>{tr('共')} {number(data.providers.total)}</small></div>
          </section>
          <section className="status-panel">
            <div className="status-panel-head"><strong>{tr('近 24 小时')}</strong>
              {data.activity.logging && <span>{tr('收到')} {number(data.activity.messagesIn)} · {tr('回复')} {number(data.activity.repliesOut)} · {tr('错误')} {number(data.activity.errors)}</span>}
            </div>
            {data.activity.logging ? <>
              <div className="status-bars" role="img" aria-label={tr('近 24 小时消息量')}>
                {data.activity.hours.map((item) => {
                  const total = item.messagesIn + item.repliesOut;
                  return <Tooltip key={item.hour} title={`${time(item.hour)} · ${tr('收到')} ${item.messagesIn} · ${tr('回复')} ${item.repliesOut}${item.errors ? ` · ${tr('错误')} ${item.errors}` : ''}`}>
                    <span className={item.errors ? 'has-error' : total ? 'has-traffic' : ''}><i style={{ height: `${Math.max(total ? 8 : 3, total / peak * 100)}%` }} /></span>
                  </Tooltip>;
                })}
              </div>
              <div className="status-bars-axis"><span>{tr('24 小时前')}</span><span>{data.activity.lastActivityAt ? `${tr('最近消息')} ${time(data.activity.lastActivityAt)}` : tr('暂无消息')}</span><span>{tr('现在')}</span></div>
              {data.activity.truncated && <small className="status-note">{tr('消息量较大，只统计了最近 5000 条记录。')}</small>}
            </> : <p className="status-note">{tr('服务端未开启对话日志，无法统计消息量。')}</p>}
          </section>
          {data.accounts.protocols.length > 0 && <section className="status-panel">
            <div className="status-panel-head"><strong>{tr('接入平台')}</strong></div>
            <div className="status-protocols">{data.accounts.protocols.map((item) => <div key={item.protocol}>
              <span className={`status-dot ${item.enabled ? 'is-ok' : 'is-off'}`} />
              <strong>{chatProtocolLabel(item.protocol, language, CHATBOT_PLUGIN_TYPE) || item.protocol}</strong>
              <small>{item.enabled} / {item.total}</small>
            </div>)}</div>
          </section>}
        </>}
      </div>
      <footer className="login-footer"><span>NONEBOTMAKER / STATUS</span><a href="#/">{tr('返回首页')}</a></footer>
    </main>
  );
}

function RoutedApp() {
  const [route, setRoute] = useState<Route>(currentRoute);
  const [authState, setAuthState] = useState<'checking' | 'authenticated' | 'error'>('checking');
  const [authError, setAuthError] = useState('');
  useEffect(() => {
    const update = () => setRoute(currentRoute());
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  useEffect(() => {
    if (route.kind !== 'admin') return;
    let active = true;
    setAuthState('checking');
    setAuthError('');
    api.me().then((result) => {
      if (!active) return;
      if (result.authenticated !== true) {
        setAuthState('error');
        go('/login');
      } else setAuthState('authenticated');
    }).catch((reason) => {
      if (!active) return;
      if (reason instanceof ApiError && reason.status === 401) {
        setAuthState('error');
        go('/login');
      } else {
        setAuthError(formatError(reason));
        setAuthState('error');
      }
    });
    return () => { active = false; };
  }, [route.kind]);
  const loginSuccess = () => { setAuthState('authenticated'); go('/admin/overview'); };
  const logout = () => { setAuthState('checking'); go('/login'); };

  if (route.kind === 'home') return <LandingPage />;
  if (route.kind === 'login') return <LoginPage onSuccess={loginSuccess} />;
  if (route.kind === 'setup') return <SetupPage />;
  if (route.kind === 'status') return <PublicStatusPage />;
  if (authState === 'checking') return <div className="auth-check"><Spin /><span>正在验证管理员会话…</span></div>;
  if (authState === 'error') return <main className="auth-error"><BrandMark /><Alert type="error" showIcon message="无法验证管理员会话" description={authError || '请重新登录后再试。'} action={<Button type="primary" href="#/login">前往登录</Button>} /><Button type="link" href="#/">返回首页</Button></main>;
  return <AdminConsole key={route.page} page={route.page} view={route.view} onLogout={logout} />;
}

function ThemedApp() {
  const { resolved } = useTheme();
  const dark = resolved === 'dark';
  return (
    <ConfigProvider
      theme={{
        algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
          colorPrimary: dark ? '#78cfc3' : '#0f8a7c',
          colorInfo: dark ? '#78cfc3' : '#0f8a7c',
          colorSuccess: dark ? '#78cfc3' : '#0f8a7c',
          colorBgBase: dark ? '#101619' : '#f4f7f6',
          colorBgContainer: dark ? '#171f22' : '#ffffff',
          colorBgElevated: dark ? '#202a2d' : '#ffffff',
          colorText: dark ? '#e6ecea' : '#16201e',
          colorTextSecondary: dark ? '#a1b0ae' : '#5c6b67',
          colorBorder: dark ? '#303d40' : '#d5dfdc',
          borderRadius: 8,
          borderRadiusLG: 12,
          borderRadiusSM: 6,
          fontFamily: '"Inter", "HarmonyOS Sans SC", "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif',
          fontSize: 14,
          controlHeight: 38,
        },
      }}
    >
      <AntApp><RoutedApp /></AntApp>
    </ConfigProvider>
  );
}

export default function App() {
  return <ThemeProvider><LanguageProvider><ThemedApp /></LanguageProvider></ThemeProvider>;
}
