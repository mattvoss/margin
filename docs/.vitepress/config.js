export default {
    title: 'margin',
    description: 'Notes in the margin of your manuscript',
    base: '/margin/docs/',
    themeConfig: {
        logo: '/logo.png',
        siteTitle: false,
        socialLinks: [
            { icon: 'github', link: 'https://github.com/prxshetty/margin' }
        ],
        sidebar: [
            {
                items: [
                    { text: 'Overview', link: '/' },
                    { text: 'Getting Started', link: '/getting-started' },
                    { text: 'AI Assist', link: '/ai-assist' },
                    {
                        text: 'Configuration',
                        collapsed: true,
                        items: [
                            { text: 'Workspaces', link: '/configuration/workspaces' },
                            { text: 'Images', link: '/configuration/images' },
                            { text: 'General', link: '/configuration/general' },
                            { text: 'Appearance', link: '/configuration/appearance' },
                            { text: 'Editor', link: '/configuration/editor' },
                            { text: 'Context', link: '/configuration/context' },
                            { text: 'Post-processing', link: '/configuration/post-processing' },
                            { text: 'Endpoints', link: '/configuration/endpoints' },
                            { text: 'Harnesses', link: '/configuration/harnesses' },
                            { text: 'Prompts', link: '/configuration/prompts' }
                        ]
                    },
                    { text: 'Writing Guide', link: '/writing-guide' },
                    { text: 'Debugging', link: '/debugging' },
                    {
                        text: 'Decisions',
                        collapsed: true,
                        items: [
                            { text: 'Lean agent context', link: '/decisions/0001-lean-agent-context' },
                            { text: 'Unified ordered context assembly', link: '/decisions/0002-unified-ordered-context-assembly' }
                        ]
                    }
                ]
            }
        ]
    }
}
