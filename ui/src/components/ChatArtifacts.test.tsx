import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { ChatArtifacts, replyArtifacts } from './ChatArtifacts'

it('finds workspace files in replies and skips URLs, code samples and parent paths', () => {
  const text = [
    '![Banner](<E:/Work/Repo/out/Banner draft.png>)',
    '[Same banner](out/Banner%20draft.png) and `out\\Demo clip.mp4`',
    'Also: report.pdf and https://example.com/remote.png',
    '[Outside](../private.png) and [Outside too](E:/Work/Other/out.png)',
    '```text', 'example.png', '```',
  ].join('\n')
  expect(replyArtifacts(text, 'e:\\work\\repo').map((file) => file.path)).toEqual([
    'out/Banner draft.png', 'out/Demo clip.mp4', 'report.pdf',
  ])
})

it('plays media inside the reply and sends a file only on request', async () => {
  const send = vi.spyOn(api, 'sendSessionArtifact').mockResolvedValue({ sent: true, message_id: 17 })
  const open = vi.spyOn(api, 'openSessionArtifact').mockResolvedValue({ opened: true })
  try {
    render(<ChatArtifacts sessionId="s1" cwd="E:/Work" text={'![Banner](banner.png)\n\n[Demo](demo.webm)\n\n[Report](report.pdf)'} />)
    expect(screen.getByAltText('Banner')).toHaveAttribute('src', '/v1/sessions/s1/artifact?path=banner.png')
    const video = screen.getByLabelText('Demo')
    expect(video.tagName).toBe('VIDEO')
    expect(video).toHaveAttribute('controls')
    const report = within(screen.getByText('report.pdf').closest('li')!)
    const menuButton = report.getByRole('button', { name: 'Actions for report.pdf' })
    expect(send).not.toHaveBeenCalled()
    expect(screen.queryByRole('menuitem', { name: 'Show in folder' })).toBeNull()
    fireEvent.click(menuButton)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Show in folder' }))
    expect(open).toHaveBeenCalledWith('s1', 'report.pdf', 'folder')
    fireEvent.click(menuButton)
    const sendButton = screen.getByRole('menuitem', { name: 'Send to my Telegram' })
    await waitFor(() => expect(sendButton).toBeEnabled())
    fireEvent.click(sendButton)
    expect(await report.findByRole('status')).toHaveTextContent('Sent to Telegram')
    expect(send).toHaveBeenCalledExactlyOnceWith('s1', 'report.pdf')
  } finally {
    send.mockRestore()
    open.mockRestore()
  }
})
