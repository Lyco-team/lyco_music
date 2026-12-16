/**
 * 会员页（移动端）多语言：验证钱包入口、积分说明与订阅激活。
 */
import React from 'react'
import { Linking } from 'react-native'
import { fireEvent, render, screen } from '@testing-library/react-native'
import MembershipScreen from '../src/screens/MembershipScreen'
import { setLocale } from '../src/lib/i18n'

jest.mock('@lxmn/core', () => ({
  ...jest.requireActual('@lxmn/core'),
}))
jest.mock('../src/license', () => ({
  activate: jest.fn(async () => ({ status: { state: 'active' }, applied: { applied: [], unavailable: [] } })),
  refreshMembership: jest.fn(async () => ({ state: 'none' })),
  deactivate: jest.fn(async () => undefined),
}))
jest.mock('../src/sync', () => ({
  connectWithMembership: jest.fn(async () => undefined),
  disconnectSync: jest.fn(async () => undefined),
}))

afterEach(async () => { await setLocale('zh-CN') })

describe('会员页 · 多语言', () => {
  it('英文：钱包提示与按钮文案取自共享字典', async () => {
    await setLocale('en-US')
    render(<MembershipScreen />)
    expect(screen.getByText('Membership')).toBeTruthy()
    expect(screen.getByText('Open Lilyco wallet')).toBeTruthy()
    expect(screen.getByText('Activate subscription')).toBeTruthy()
    expect(screen.getByText('Activate')).toBeTruthy()
    expect(screen.getByText('Check')).toBeTruthy()
    expect(screen.getByText('Adding points does not activate music membership. Use your existing subscription link to activate it.')).toBeTruthy()
    expect(await screen.findByPlaceholderText('Paste subscription link or token')).toBeTruthy()
  })

  it('默认中文：区分充值和开通会员', async () => {
    await setLocale('zh-CN')
    render(<MembershipScreen />)
    expect(screen.getByText('音乐会员')).toBeTruthy()
    expect(screen.getByText('打开 Lilyco 钱包')).toBeTruthy()
    expect(screen.getByText('激活订阅')).toBeTruthy()
    expect(screen.getByText('激活')).toBeTruthy()
    expect(screen.getByText('查询')).toBeTruthy()
    expect(screen.getByText('钱包充值仅增加积分，无法开通音乐会员。已有会员请使用订阅链接激活。')).toBeTruthy()
    expect(await screen.findByPlaceholderText('粘贴订阅链接或令牌')).toBeTruthy()
  })

  it('点击充值时打开统一钱包', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined)
    try {
      await setLocale('zh-CN')
      render(<MembershipScreen />)
      fireEvent.press(screen.getByText('打开 Lilyco 钱包'))
      expect(open).toHaveBeenCalledWith('https://lilyco42.top/#/wallet')
      expect(await screen.findByPlaceholderText('粘贴订阅链接或令牌')).toBeTruthy()
    } finally {
      open.mockRestore()
    }
  })

  it('空链接激活时给出英文报错', async () => {
    await setLocale('en-US')
    render(<MembershipScreen />)
    fireEvent.press(screen.getByText('Activate'))
    expect(await screen.findByText('Paste a subscription link or token first')).toBeTruthy()
  })
})
