const QUERY = {
  clipboard: '?clipboard',
  none: '?none',
  last: ''
}

// 必须用 tabs.create + runtime.getURL 打开：这样开出来的扩展页读剪贴板不弹授权框
function open (mode) {
  return chrome.tabs.create({
    url: chrome.runtime.getURL('index.html' + (QUERY[mode] ?? QUERY.clipboard))
  })
}

chrome.action.onClicked.addListener(() => open('clipboard'))

chrome.commands.onCommand.addListener((command) => {
  if (command === 'open-with-clipboard') open('clipboard')
})

chrome.omnibox.setDefaultSuggestion({ description: '读取剪贴板并格式化（可输入 none / last）' })

chrome.omnibox.onInputChanged.addListener((text, suggest) => {
  suggest([
    { content: 'clipboard', description: '剪贴板 —— 读取剪贴板内容并格式化' },
    { content: 'none', description: '空白 —— 打开一个空编辑器' },
    { content: 'last', description: '上次 —— 恢复上次编辑的内容' }
  ])
})

chrome.omnibox.onInputEntered.addListener((text) => open(text.trim().toLowerCase()))
