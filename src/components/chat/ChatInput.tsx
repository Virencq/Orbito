import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react'
import { createPortal } from 'react-dom'
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { Send, Square, X, File, Folder, Paperclip, FolderPlus, Mic, LoaderCircle } from 'lucide-react'
import { TextField, TextArea } from "@heroui/react"
import { Button, Card } from '../ui'
import { useChatAttachments } from './useChatAttachments'
import { useSkillStore } from '../../stores/skillStore'
import { JCodeModelControls } from '../settings/JCodeModelControls'
import {
  isTauriRuntime,
  startBrowserRecording,
  type BrowserRecordingSession,
} from '../../utils/voiceInput'
import {
  loadVoiceApiConfig,
  transcribeAudioBlob,
} from '../../utils/voiceApi'

export interface ImageAttachment {
  data: string
  mimeType: string
}

// Keep unsent text in memory only, across project and workspace switches.
const drafts = new Map<string, string>()

interface ChatInputProps {
  canSubmit?: () => boolean
  draftKey?: string
  onSubmit: (content: string, images?: ImageAttachment[]) => void
  onAbort?: () => void
  isStreaming?: boolean
  disabled?: boolean
  placeholder?: string
  variant?: 'default' | 'hero'
  draftValue?: string | null
}

export function ChatInput({
  onSubmit,
  onAbort,
  isStreaming = false,
  disabled = false,
  placeholder,
  variant = 'default',
  draftKey,
  canSubmit,
  draftValue = null,
}: ChatInputProps) {
  const { t } = useTranslation()
  const [input, setInput] = useState(() => draftKey ? drafts.get(draftKey) ?? '' : '')
  useLayoutEffect(() => {
    if (!draftKey) return
    if (input) drafts.set(draftKey, input)
    else drafts.delete(draftKey)
  }, [draftKey, input])
  const {
    attachments,
    isDragOver,
    removeAttachment,
    clearAttachments,
    pickFolder,
    pickFiles,
    handleDrop,
    handleDragOver,
    handleDragLeave,
    handlePaste,
  } = useChatAttachments({ disabled, isStreaming })
  const [showAddMenu, setShowAddMenu] = useState(false)
  const [showSkillsMenu, setShowSkillsMenu] = useState(false)
  const [activeSkillSuggestion, setActiveSkillSuggestion] = useState(0)
  // Select the stable store array; filtering inside the selector creates a new
  // snapshot on every read and can trigger React's maximum-update-depth error.
  const allSkills = useSkillStore((state) => state.skills)
  const skills = allSkills.filter((skill) => skill.enabled)
  const slashMatch = input.match(/(?:^|\s)\/([\w-]*)$/)
  const slashQuery = slashMatch?.[1]?.toLowerCase() ?? ''
  const slashSuggestions = slashMatch
    ? skills.filter((skill) => skill.name.toLowerCase().includes(slashQuery))
    : []
  const showSlashSuggestions = !!slashMatch && slashSuggestions.length > 0
  useEffect(() => setActiveSkillSuggestion(0), [slashQuery])
  const addMenuRef = useRef<HTMLDivElement>(null)
  const [recording, setRecording] = useState(false)
  const [dictationBusy, setDictationBusy] = useState(false)
  const [dictationError, setDictationError] = useState<string | null>(null)
  const [recordingSeconds, setRecordingSeconds] = useState(0)
  const composingRef = useRef(false)
  const recorderRef = useRef<BrowserRecordingSession | null>(null)

  useEffect(() => {
    if (!showAddMenu) { setShowSkillsMenu(false); return }
    const close = (event: MouseEvent) => {
      if (!addMenuRef.current?.contains(event.target as Node)) setShowAddMenu(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowAddMenu(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', onKey)
    }
  }, [showAddMenu])

  const submitWithAttachments = useCallback(() => {
    if (recording || dictationBusy) return
    if (disabled || isStreaming || canSubmit?.() === false || (!input.trim() && attachments.length === 0)) return

    const parts: string[] = []
    const images: ImageAttachment[] = []

    // File references — rendered as styled chips via Markdown
    for (const att of attachments) {
      // Images with base64 data are sent as multimodal content
      if (att.data && att.mimeType?.startsWith('image/')) {
        images.push({ data: att.data, mimeType: att.mimeType })
      }
      parts.push(`[File: ${att.name}](${att.path || '#'})`)
    }

    const userText = input.trim()
    if (userText) parts.push(userText)

    clearAttachments()
    if (draftKey) drafts.delete(draftKey)

    onSubmit(parts.join('\n'), images.length > 0 ? images : undefined)
    setInput('')
  }, [input, attachments, onSubmit, clearAttachments, disabled, isStreaming, draftKey, canSubmit, recording, dictationBusy])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (showSlashSuggestions && !composingRef.current) {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          setActiveSkillSuggestion((index) => (index + 1) % slashSuggestions.length)
          return
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          setActiveSkillSuggestion((index) => (index - 1 + slashSuggestions.length) % slashSuggestions.length)
          return
        }
        if (e.key === 'Escape') {
          setInput((current) => current.replace(/(?:^|\s)\/[\w-]*$/, '').trimEnd())
          setActiveSkillSuggestion(0)
          return
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          const skill = slashSuggestions[activeSkillSuggestion] ?? slashSuggestions[0]
          if (skill) {
            const instruction = `Use the "${skill.name}" skill for this task. `
            setInput((current) => current.replace(/(?:^|\s)\/[\w-]*$/, instruction).trimStart())
            setActiveSkillSuggestion(0)
          }
          return
        }
      }
      if (e.key === 'Enter' && !e.shiftKey && !composingRef.current) {
        e.preventDefault()
        if ((input.trim() || attachments.length > 0) && !isStreaming && !disabled && !recording && !dictationBusy) {
          submitWithAttachments()
        }
      }
    },
    [input, attachments, isStreaming, disabled, submitWithAttachments, recording, dictationBusy, showSlashSuggestions, slashSuggestions, activeSkillSuggestion],
  )

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault()
      submitWithAttachments()
    },
    [submitWithAttachments],
  )

  const handleCompositionStart = useCallback(() => {
    composingRef.current = true
  }, [])

  const handleCompositionEnd = useCallback(() => {
    composingRef.current = false
  }, [])

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [skillPickerStyle, setSkillPickerStyle] = useState<CSSProperties>({})

  useEffect(() => {
    if (draftValue !== null && draftValue !== undefined) {
      setInput(draftValue)
      requestAnimationFrame(() => textareaRef.current?.focus())
    }
  }, [draftValue])

  useEffect(() => {
    if (!recording) {
      setRecordingSeconds(0)
      return
    }
    const started = Date.now()
    const timer = window.setInterval(() => {
      setRecordingSeconds(Math.floor((Date.now() - started) / 1000))
    }, 500)
    return () => window.clearInterval(timer)
  }, [recording])

  useEffect(() => {
    if (!recording) return
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      recorderRef.current?.cancel()
      recorderRef.current = null
      setRecording(false)
    }
    window.addEventListener('keydown', cancelOnEscape)
    return () => window.removeEventListener('keydown', cancelOnEscape)
  }, [recording])

  useEffect(() => () => {
    recorderRef.current?.cancel()
    recorderRef.current = null
  }, [])

  const toggleDictation = async () => {
    if (!isTauriRuntime() || dictationBusy) return
    setDictationError(null)
    try {
      if (recording && recorderRef.current) {
        const session = recorderRef.current
        recorderRef.current = null
        setRecording(false)
        setDictationBusy(true)
        const blob = await session.stop()
        const transcript = (await transcribeAudioBlob(blob)).trim()
        if (transcript) {
          setInput((draft) => draft.trim() ? `${draft.trimEnd()} ${transcript}` : transcript)
        }
        textareaRef.current?.focus()
        return
      }
      const config = loadVoiceApiConfig()
      if (!config.enabled) {
        setDictationError('Enable Voice API under Settings → Voice to use speech-to-text.')
        return
      }
      const session = await startBrowserRecording()
      recorderRef.current = session
      setRecording(true)
    } catch (reason) {
      recorderRef.current?.cancel()
      recorderRef.current = null
      setRecording(false)
      setDictationError(String(reason))
    } finally {
      setDictationBusy(false)
    }
  }

  // Auto-resize logic
  // Keep an empty/reopened composer compact. HeroUI can retain the previous
  // textarea height between session changes, so explicitly collapse before
  // measuring new content.
  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return

    const minHeight = variant === 'hero' ? 64 : 52
    const maxHeight = 240
    textarea.style.minHeight = `${minHeight}px`
    textarea.style.maxHeight = `${maxHeight}px`
    textarea.style.height = `${minHeight}px`

    if (!input.trim()) {
      textarea.style.overflowY = 'hidden'
      return
    }

    textarea.style.height = 'auto'
    const measuredHeight = Math.max(minHeight, Math.min(textarea.scrollHeight, maxHeight))
    textarea.style.height = `${measuredHeight}px`
    textarea.style.overflowY = textarea.scrollHeight > maxHeight ? 'auto' : 'hidden'
  }, [input, variant])

  const isHero = variant === 'hero'
  useLayoutEffect(() => {
    if (!showSlashSuggestions) return
    const updatePosition = () => {
      const rect = textareaRef.current?.getBoundingClientRect()
      if (!rect) return
      const maxHeight = Math.max(120, Math.min(560, window.innerHeight * 0.65, rect.top - 16))
      setSkillPickerStyle({ position: 'fixed', left: Math.max(8, rect.left), top: Math.max(8, rect.top - maxHeight - 8), width: Math.min(Math.max(rect.width, 280), window.innerWidth - 16), maxHeight, zIndex: 9999 })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [showSlashSuggestions, slashSuggestions.length])
  const voiceEnabled = loadVoiceApiConfig().enabled
  const recordingTime = `${Math.floor(recordingSeconds / 60)}:${String(recordingSeconds % 60).padStart(2, '0')}`

  return (
    <div
      className={isHero ? "w-full mx-auto px-0 pb-0" : "w-full max-w-(--spacing-chat-max) mx-auto px-5 pb-3"}
      onDrop={handleDrop}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
    >
      {dictationError && (
        <div role="alert" className="mb-2 rounded-lg border border-red-500/20 bg-red-500/8 px-3 py-2 text-sm text-red-500">
          {dictationError}
        </div>
      )}
      <form onSubmit={handleSubmit}>
        <Card
          variant={isHero ? 'glass' : 'default'}
          className={`relative group transition-colors duration-150 border border-border ${
            isHero ? 'shadow-none rounded-[16px] bg-surface p-0 overflow-visible' : 'shadow-sm rounded-xl bg-surface/96 p-1.5 overflow-visible'
          } ${isDragOver ? 'ring-2 ring-accent ring-offset-2 ring-offset-bg' : 'focus-ring-accent'}`}
        >
          {isDragOver && (
            <div className="absolute inset-0 z-10 flex items-center justify-center rounded-[inherit] bg-surface/96 pointer-events-none">
              <div className="rounded-lg border border-dashed border-accent/50 bg-accent-subtle px-8 py-5 animate-fade-in">
                <p className="text-sm font-semibold text-accent flex items-center gap-2">
                  <Paperclip size={18} />
                  Drop files here
                </p>
              </div>
            </div>
          )}

          <div className="flex flex-col">
            {showSlashSuggestions && createPortal(
              <div role="listbox" aria-label="Skill suggestions" style={skillPickerStyle} className="flex flex-col overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface shadow-xl">
                <div className="sticky top-0 z-10 shrink-0 border-b border-border bg-surface px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">Skills · ↑↓ to navigate · Enter to select</div>
                {slashSuggestions.map((skill, index) => (
                  <button
                    key={skill.name}
                    type="button"
                    role="option"
                    aria-selected={index === activeSkillSuggestion}
                    onMouseEnter={() => setActiveSkillSuggestion(index)}
                    onClick={() => {
                      const instruction = `Use the "${skill.name}" skill for this task. `
                      setInput((current) => current.replace(/(?:^|\s)\/[\w-]*$/, instruction).trimStart())
                      setActiveSkillSuggestion(0)
                      requestAnimationFrame(() => textareaRef.current?.focus())
                    }}
                    className={`flex w-full flex-col px-3 py-2 text-left ${index === activeSkillSuggestion ? 'bg-surface-hover' : 'hover:bg-surface-hover'}`}
                  >
                    <span className="text-[13px] font-medium text-text">/{skill.name}</span>
                    <span className="line-clamp-1 text-[11px] text-text-tertiary">{skill.description}</span>
                  </button>
                ))}
              </div>,
              document.body
            )}
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2 px-4 pt-3 pb-1 animate-fade-in">
                {attachments.map((att, idx) => (
                  <div
                    key={idx}
                    className="group/att inline-flex items-center gap-2 rounded-lg border border-border bg-surface-secondary/70 pl-3 pr-2 py-2 text-[12px] transition-colors hover:border-accent/50 hover:bg-surface-secondary"
                    title={att.path}
                  >
                    {att.isDir ? <Folder size={14} className="text-accent" /> : <File size={14} className="text-accent" />}
                    <span className="max-w-[180px] truncate text-text-secondary font-bold tracking-tight">{att.name}</span>
                    <button
                      type="button"
                      onClick={() => removeAttachment(idx)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-tertiary hover:bg-red-500/10 hover:text-red-500 transition-all opacity-40 group-hover/att:opacity-100"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {recording && (
              <div className="mx-3 mt-3 flex items-center gap-3 rounded-lg border border-red-500/15 bg-red-500/5 px-3 py-2.5 text-red-500">
                <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse" />
                <span className="text-xs font-bold">Recording · {recordingTime}</span>
                <span className="ml-auto text-[11px] text-text-tertiary">Esc to cancel</span>
              </div>
            )}

            <div className="flex flex-col px-3">
            <div className="flex-1">
              <TextField
                value={input}
                onChange={setInput}
                isDisabled={disabled || recording || dictationBusy}
                className={`w-full selection:bg-accent/20 ${isHero ? "cowork-hero-input" : ""}`}
              >
                <TextArea
                  ref={textareaRef}
                  onKeyDown={handleKeyDown}
                  onPaste={handlePaste}
                  onCompositionStart={handleCompositionStart}
                  onCompositionEnd={handleCompositionEnd}
                  placeholder={attachments.length > 0 ? t('chat.input.placeholderWithFiles') : (placeholder || t('chat.input.placeholder'))}
                  className={`w-full bg-transparent hover:bg-transparent focus:!ring-0 focus:!outline-none shadow-none border-none px-4 py-3.5 text-[14px] font-medium leading-relaxed custom-scrollbar text-text placeholder:text-text-quaternary/60 resize-none selection:bg-accent/20 ${isHero ? '!min-h-16 !max-h-[240px] overflow-y-auto' : 'min-h-[52px] max-h-[240px]'}`}
                  rows={1}
                />
              </TextField>
            </div>

              <div className="w-full min-h-11 flex items-center justify-between gap-2 px-1 border-t border-border">
                {isHero ? (
                  <>
                    <div className="flex items-center gap-1">
                    <div ref={addMenuRef} className="relative z-[80]">
                      <button
                        type="button"
                        onClick={() => setShowAddMenu((open) => !open)}
                        className="h-8 w-8 rounded-md grid place-items-center text-text-secondary hover:bg-surface-hover"
                        title="Add"
                        aria-label="Add"
                        aria-expanded={showAddMenu}
                      >
                        <span className="text-[22px] leading-none">+</span>
                      </button>
                      {showAddMenu && (
                        <div className="absolute bottom-10 left-0 z-50 w-64 overflow-hidden rounded-xl border border-border bg-surface p-1.5 shadow-xl">
                          <button
                            type="button"
                            onClick={() => { setShowAddMenu(false); void pickFiles() }}
                            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] text-text hover:bg-surface-hover"
                          >
                            <Paperclip size={16} />
                            <span>Add files or photos</span>
                            <span className="ml-auto text-[10px] text-text-tertiary">Ctrl+U</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowSkillsMenu((open) => !open)}
                            aria-expanded={showSkillsMenu}
                            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] text-text hover:bg-surface-hover"
                          >
                            <span className="w-4 text-center">✦</span>
                            <span>Skills</span>
                            <span className="ml-auto text-text-tertiary">{showSkillsMenu ? '⌄' : '›'}</span>
                          </button>
                          {showSkillsMenu && (
                            <div className="my-1 max-h-56 overflow-y-auto border-t border-border pt-1">
                              {skills.length > 0 ? skills.map((skill) => (
                                <button
                                  key={skill.name}
                                  type="button"
                                  title={skill.description}
                                  onClick={() => {
                                    const instruction = `Use the "${skill.name}" skill for this task. `
                                    setInput((current) => current.trim() ? `${current.trimEnd()}\n\n${instruction}` : instruction)
                                    setShowSkillsMenu(false)
                                    setShowAddMenu(false)
                                    requestAnimationFrame(() => textareaRef.current?.focus())
                                  }}
                                  className="flex w-full flex-col rounded-lg px-3 py-2 text-left hover:bg-surface-hover"
                                >
                                  <span className="text-[12px] font-medium text-text">{skill.name}</span>
                                  <span className="line-clamp-2 text-[10px] text-text-tertiary">{skill.description}</span>
                                </button>
                              )) : (
                                <p className="px-3 py-3 text-xs text-text-tertiary">No active skills found. Scan skills in Settings → Skills.</p>
                              )}
                            </div>
                          )}
                          <button
                            type="button"
                            onClick={() => setShowAddMenu(false)}
                            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] text-[#302c28] hover:bg-[#f5f2ef]"
                          >
                            <span className="w-4 text-center">▦</span>
                            <span>Connectors</span>
                            <span className="ml-auto text-[#aaa39c]">›</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowAddMenu(false)}
                            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] text-[#302c28] hover:bg-[#f5f2ef]"
                          >
                            <span className="w-4 text-center">⌘</span>
                            <span>Plugins</span>
                            <span className="ml-auto text-[#aaa39c]">›</span>
                          </button>
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void pickFolder()}
                      disabled={disabled || isStreaming}
                      className="h-8 w-8 rounded-md grid place-items-center text-[#625b54] hover:bg-[#f2efec] disabled:opacity-40"
                      title="Choose project folder"
                      aria-label="Choose project folder"
                    >
                      <FolderPlus size={16} />
                    </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <JCodeModelControls compact />
                      {isTauriRuntime() && (
                        <Button type="button" variant={recording ? 'danger' : 'secondary'} size="icon"
                          aria-label={recording ? 'Stop recording' : 'Voice input (API)'}
                          title={recording ? 'Stop and transcribe' : voiceEnabled ? 'Record and transcribe via Voice API' : 'Enable Voice API under Settings → Voice'}
                          isDisabled={dictationBusy || disabled || isStreaming}
                          onClick={() => void toggleDictation()} className="w-8 h-8 rounded-lg">
                          {dictationBusy ? <LoaderCircle size={16} className="animate-spin" /> : recording ? <Square size={14} fill="currentColor" /> : <Mic size={16} />}
                        </Button>
                      )}
                      <Button
                        type="submit"
                        variant="secondary"
                        size="icon"
                        aria-label="Send message"
                        isDisabled={(!input.trim() && attachments.length === 0) || disabled}
                        className={`w-8 h-8 rounded-lg border border-[#e6e1dc] bg-white text-[#aaa39c] ${input.trim() || attachments.length > 0 ? 'opacity-100 text-[#6f675f]' : 'opacity-70'}`}
                      >
                        <Send size={15} strokeWidth={2.4}/>
                      </Button>
                    </div>
                  </>
                ) : (
                  <>

                      <div className="flex w-full items-center gap-2">
                        <div ref={addMenuRef} className="relative z-[80]">
                          <button
                            type="button"
                            onClick={() => setShowAddMenu((open) => !open)}
                            disabled={disabled || isStreaming}
                            className="h-9 w-9 rounded-lg grid place-items-center text-text-secondary hover:bg-surface-hover disabled:opacity-40"
                            title="Add files or photos"
                            aria-label="Add files or photos"
                            aria-expanded={showAddMenu}
                          >
                            <span className="text-[22px] leading-none">+</span>
                          </button>
                          {showAddMenu && (
                            <div className="absolute bottom-11 left-0 z-50 w-64 overflow-hidden rounded-xl border border-border bg-surface p-1.5 shadow-xl">
                              <button
                                type="button"
                                onClick={() => { setShowAddMenu(false); void pickFiles() }}
                                className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] text-text hover:bg-surface-hover"
                              >
                                <Paperclip size={16} />
                                <span>Add files or photos</span>
                                <span className="ml-auto text-[10px] text-text-tertiary">Ctrl+U</span>
                              </button>
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void pickFolder()}
                          disabled={disabled || isStreaming}
                          className="h-9 w-9 rounded-lg grid place-items-center text-text-secondary hover:bg-surface-hover disabled:opacity-40"
                          title="Choose project folder"
                          aria-label="Choose project folder"
                        >
                          <FolderPlus size={16} />
                        </button>
                        <div className="ml-auto flex items-center gap-2">
                        <JCodeModelControls compact />
                        {isTauriRuntime() && (
                          <Button
                            type="button"
                            variant={recording ? 'danger' : 'secondary'}
                            size="icon"
                            aria-label={recording ? 'Stop recording' : 'Voice input (API)'}
                            title={recording ? 'Stop and transcribe' : voiceEnabled ? 'Record and transcribe via Voice API' : 'Enable Voice API under Settings → Voice'}
                            isDisabled={dictationBusy || disabled || isStreaming}
                            onClick={() => void toggleDictation()}
                            className={`w-9 h-9 rounded-lg ${!voiceEnabled && !recording ? 'opacity-45' : ''}`}
                          >
                            {dictationBusy ? <LoaderCircle size={17} className="animate-spin" /> : recording ? <Square size={15} fill="currentColor" /> : <Mic size={18} />}
                          </Button>
                        )}
                        {isStreaming ? (
                          <Button
                            type="button"
                            variant="danger"
                            size="icon"
                            aria-label="Stop generating"
                            onClick={onAbort}
                            className="w-9 h-9 rounded-lg animate-fade-in"
                          >
                            <Square size={16} fill="currentColor" />
                          </Button>
                        ) : (
                        <Button
                          type="submit"
                          variant="primary"
                          size="icon"
                          aria-label="Send message"
                          isDisabled={(!input.trim() && attachments.length === 0) || disabled || recording || dictationBusy}
                          className={`w-9 h-9 rounded-lg transition-colors duration-150 ${(input.trim() || attachments.length > 0) && !recording && !dictationBusy ? 'opacity-100' : 'opacity-30 pointer-events-none'}`}
                        >
                          <Send size={18} strokeWidth={3} className={input.trim() || attachments.length > 0 ? 'translate-x-0.5 -translate-y-0.5' : ''}/>
                        </Button>
                        )}
                        </div>
                      </div>
                  </>
                )}
              </div>            </div>
          </div>
        </Card>
      </form>
    </div>
  )
}
