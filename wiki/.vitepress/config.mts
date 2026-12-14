import { defineConfig } from 'vitepress';
import { defineTeekConfig } from 'vitepress-theme-teek/config';

const teekConfig = defineTeekConfig({
  teekTheme: true,
  teekHome: false,
  vpHome: true,
  pageStyle: 'default',
  breadcrumb: {
    enabled: true,
  },
  codeBlock: {
    enabled: true,
  },
  backTop: {
    enabled: true,
  },
  footerInfo: {
    enabled: false,
  },
  themeEnhance: {
    enabled: true,
    position: 'top',
    themeColor: {
      defaultColorName: 'tk-primary',
      defaultSpread: true,
    },
    spotlight: {
      defaultValue: false,
    },
  },
  vitePlugins: {
    sidebar: false,
    permalink: false,
    autoFrontmatter: false,
    docAnalysis: false,
  },
});

export default defineConfig({
  extends: teekConfig,
  title: '计算资源使用指南',
  description: '服务器接入、GPU 算力、NAS 存储与使用说明',
  base: '/wiki/docs/',
  cleanUrls: true,
  srcExclude: ['**/AGENTS.md', '**/README.md'],
  head: [
    [
      'script',
      {},
      `(() => {
        try {
          if (window.self !== window.top) {
            document.documentElement.classList.add('labhub-embedded');
          }
        } catch {
          document.documentElement.classList.add('labhub-embedded');
        }
      })();`,
    ],
  ],
  locales: {
    root: {
      label: '简体中文',
      lang: 'zh-CN',
      title: '计算资源使用指南',
      description: '服务器接入、GPU 算力、NAS 存储与使用说明',
      themeConfig: {
        outline: {
          label: '本页目录',
        },
        sidebarMenuLabel: '菜单',
        returnToTopLabel: '回到顶部',
        darkModeSwitchLabel: '外观',
        langMenuLabel: '切换语言',
        docFooter: {
          prev: '上一页',
          next: '下一页',
        },
      },
    },
    en: {
      label: 'English',
      lang: 'en-US',
      link: '/en/',
      title: 'Computing Resources Guide',
      description: 'Server access, GPU computing, NAS storage, and usage guidelines',
      themeConfig: {
        outline: {
          label: 'On this page',
        },
        sidebarMenuLabel: 'Menu',
        returnToTopLabel: 'Return to top',
        darkModeSwitchLabel: 'Appearance',
        langMenuLabel: 'Change language',
        docFooter: {
          prev: 'Previous page',
          next: 'Next page',
        },
      },
    },
  },
  themeConfig: {
    search: {
      provider: 'local',
      options: {
        locales: {
          root: {
            translations: {
              button: {
                buttonText: '搜索文档',
                buttonAriaLabel: '搜索文档',
              },
              modal: {
                displayDetails: '显示详情列表',
                resetButtonTitle: '重置搜索',
                backButtonTitle: '关闭搜索',
                noResultsText: '没有找到相关结果',
                footer: {
                  selectText: '选择',
                  selectKeyAriaLabel: '回车确认',
                  navigateText: '切换',
                  navigateUpKeyAriaLabel: '向上',
                  navigateDownKeyAriaLabel: '向下',
                  closeText: '关闭',
                  closeKeyAriaLabel: 'Esc 退出',
                },
              },
            },
          },
          en: {
            translations: {
              button: {
                buttonText: 'Search',
                buttonAriaLabel: 'Search',
              },
              modal: {
                displayDetails: 'Display detailed list',
                resetButtonTitle: 'Reset search',
                backButtonTitle: 'Close search',
                noResultsText: 'No results found',
                footer: {
                  selectText: 'to select',
                  selectKeyAriaLabel: 'enter',
                  navigateText: 'to navigate',
                  navigateUpKeyAriaLabel: 'up arrow',
                  navigateDownKeyAriaLabel: 'down arrow',
                  closeText: 'to close',
                  closeKeyAriaLabel: 'escape',
                },
              },
            },
          },
        },
      },
    },
  },
});
