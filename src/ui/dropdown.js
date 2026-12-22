let open = null

/** jsoneditor 没有导出内部的 ContextMenu，这里用它自带的 CSS 拼一个同样观感的下拉 */
export function showDropdown (anchor, items) {
  closeDropdown()

  const list = document.createElement('ul')
  list.className = 'jsoneditor-menu'

  for (const item of items) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'jsoneditor-type-modes' + (item.subtext ? ' dropdown-item--rich' : '')
    button.title = item.title || item.text
    button.appendChild(element('div', 'jsoneditor-icon'))
    if (item.subtext) {
      const content = element('div', 'dropdown-item__body')
      content.appendChild(element('div', 'dropdown-item__title', item.text))
      content.appendChild(element('div', 'dropdown-item__sub', item.subtext))
      button.appendChild(content)
    } else {
      button.appendChild(element('div', 'jsoneditor-text', item.text))
    }
    button.onclick = (event) => {
      event.preventDefault()
      closeDropdown()
      item.select()
    }

    const li = document.createElement('li')
    li.appendChild(button)

    if (item.remove) {
      const del = document.createElement('button')
      del.type = 'button'
      del.className = 'dropdown-item__remove'
      del.title = '删除这条历史'
      del.textContent = '×'
      del.onclick = async (event) => {
        event.preventDefault()
        event.stopPropagation()
        const keepOpen = await item.remove()
        if (keepOpen === false) {
          closeDropdown()
        } else {
          li.remove()
          if (!list.children.length) closeDropdown()
        }
      }
      li.className = 'dropdown-item-row'
      li.appendChild(del)
    }

    list.appendChild(li)
  }

  const menu = element('div', 'jsoneditor-contextmenu' + (items.some((i) => i.subtext) ? ' dropdown--rich' : ''))
  menu.style.left = '0'
  menu.style.top = anchor.offsetHeight + 'px'
  menu.appendChild(list)

  open = element('div', 'jsoneditor-contextmenu-root')
  open.appendChild(menu)
  anchor.parentNode.appendChild(open)

  document.addEventListener('mousedown', onMouseDown, true)
  document.addEventListener('keydown', onKeyDown, true)
}

export function closeDropdown () {
  if (!open) return
  open.remove()
  open = null
  document.removeEventListener('mousedown', onMouseDown, true)
  document.removeEventListener('keydown', onKeyDown, true)
}

function element (tag, className, text) {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/** 点在下拉内部不能立刻关闭，否则按钮会在 click 之前就离开 DOM，选项点不动 */
function onMouseDown (event) {
  if (open?.contains(event.target)) return
  closeDropdown()
}

function onKeyDown (event) {
  if (event.key === 'Escape') closeDropdown()
}
