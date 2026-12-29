/* Who changes which table, for `boundaries/table-owners` (scripts/lint-import-boundaries.mjs): a table's rows are
   inserted, updated and deleted in one file of server/, or in the files of one folder. Everyone else calls a function
   of that file, with their transaction when the change belongs to a larger one. Reading is not restricted: a query may
   join any table. */

/** Table, as server/db/schema.ts and authSchema.ts export it -> the file that changes it, or `folder/`. */
export const OWNERS = {
  /* a canvas and what is on it */
  assetRefs: 'db/',
  canvasMembers: 'db/',
  canvases: 'db/',
  comments: 'db/',
  componentRevisions: 'db/',
  components: 'db/',
  decisions: 'db/',
  designTokens: 'canvas/postgresBackend',
  feedback: 'db/',
  frameVersions: 'db/',
  frames: 'db/',
  guidelineVersions: 'db/',
  guidelines: 'db/',
  memoryProposals: 'db/',
  propertyEdits: 'db/',
  tasks: 'db/',
  actorCleanups: 'canvas/actor/actorBackend',
  actorTicketHolders: 'workspaces/accessReads',

  /* accounts */
  account: 'accounts/auth',
  agentKeys: 'accounts/agentKeys',
  featureFlags: 'accounts/featureFlags',
  instanceSettings: 'accounts/instanceSettings',
  notificationPrefs: 'accounts/notificationPrefs',
  oauthAccessToken: 'accounts/mcpConnections',
  oauthConsent: 'accounts/mcpConnections',
  oauthRefreshToken: 'accounts/mcpConnections',
  onboardingProfiles: 'accounts/onboardingProfiles',
  safetyReports: 'accounts/routes/contentSafety',
  safetyTerms: 'accounts/routes/contentSafety',
  session: 'accounts/agentKeys',
  user: 'accounts/auth',
  userBlocks: 'accounts/routes/contentSafety',

  /* workspaces */
  agentOverrides: 'workspaces/customAgents',
  customAgents: 'workspaces/customAgents',
  folderGrants: 'workspaces/folders',
  folders: 'workspaces/folders',
  residentUsage: 'workspaces/allowance',
  skills: 'workspaces/skills',
  stripeCustomers: 'workspaces/workspaceBilling',
  stripeSubscriptions: 'workspaces/workspaceBilling',
  userGroupMembers: 'workspaces/folders',
  userGroups: 'workspaces/folders',
  workspaceInvites: 'workspaces/workspaceMembers',
  workspaceMembers: 'workspaces/workspaceMembers',
  workspaceSubscriptions: 'workspaces/workspaceBilling',
  workspaces: 'workspaces/workspaces',

  /* assets, imports, models and agents */
  agentDefaults: 'models/agentDefaults',
  agentFeedback: 'agents/agentFeedback',
  assets: 'assets/assets',
  backgrounds: 'assets/backgrounds',
  cliAgentPreferences: 'models/cliAgentPreferences',
  fonts: 'assets/fontLibrary',
  imageDescriptionPrefs: 'assets/imageDescriptionPrefs',
  imagePrefs: 'agents/imagePrefs',
  localAgentPreferences: 'models/localAgentPreferences',
  modelAccounts: 'models/modelAccounts',
  syncEdges: 'imports/ingest',
  syncKeys: 'imports/ingest',
  syncLinks: 'imports/ingest',

  /* integrations */
  automationApprovals: 'integrations/automations',
  automationRuns: 'integrations/automations',
  automations: 'integrations/automations',
  githubConnections: 'integrations/github',
  integrations: 'integrations/connections',
  linearInstallations: 'integrations/linear/oauth',
  linearOAuthStates: 'integrations/linear/oauth',
  linearSessions: 'integrations/linear/jobs',
  liveActivities: 'integrations/liveActivities',
  liveActivityStarters: 'integrations/liveActivities',
  slackInstallations: 'integrations/slack/oauth',
  slackOAuthStates: 'integrations/slack/oauth',
  slackSessions: 'integrations/slack/jobs',
  storybookSources: 'integrations/storybook/sources',
  webhooks: 'integrations/webhooks',
}

/** Files that changed a table of another when the owners were named: file -> those tables. This list only gets shorter.
 *  Lint asks for an entry back once the file leaves the table alone. */
export const ALSO_CHANGING = {
  'accounts/avatars': ['user'],
  'assets/imageDescriptions': ['assets'],
  'canvas/canvasMoves': ['canvases', 'components', 'componentRevisions', 'designTokens', 'frames'],
  'canvas/frames/serverPropertyEdit': ['frames'],
  'integrations/automations': ['tasks'],
  'integrations/linear/jobs': ['canvases', 'linearInstallations', 'tasks'],
  'integrations/slack/jobs': ['canvases', 'slackInstallations', 'tasks'],
  'workspaces/accessReads': ['canvases'],
  'workspaces/folders': ['canvases', 'workspaceMembers'],
  'workspaces/workspaceBilling': ['workspaces'],
  'workspaces/workspaces': ['canvases', 'workspaceInvites', 'workspaceMembers'],
}
