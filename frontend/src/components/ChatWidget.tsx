"use client"

import * as React from "react"
import { useState, useCallback } from "react"
import { MessageCircle, Send, X, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  MessageScrollerProvider,
  MessageScroller,
  MessageScrollerViewport,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerButton,
} from "@/components/ui/message-scroller"
import {
  MessageGroup,
  Message,
  MessageAvatar,
  MessageContent,
  MessageFooter,
} from "@/components/ui/message"
import { Bubble, BubbleContent } from "@/components/ui/bubble"

interface ChatMessage {
  id: string
  role: "user" | "assistant"
  content: string
  time: Date
}

const MOCK_RESPONSES = [
  "I understand. Let me help you with that.",
  "That's a great question. Here's what I think...",
  "I can assist you with that. Let me provide some details.",
  "Thanks for asking. Here's the information you need.",
  "I'm here to help! What else would you like to know?",
]

export function ChatWidget() {
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      content:
        "Welcome to ChannelSync! How can I help you today? You can ask about your clients, metrics, or platform connections.",
      time: new Date(),
    },
  ])
  const [inputValue, setInputValue] = useState("")
  const [isLoading, setIsLoading] = useState(false)

  const sendMessage = useCallback(() => {
    const text = inputValue.trim()
    if (!text || isLoading) return

    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: text,
      time: new Date(),
    }

    setMessages((prev) => [...prev, userMessage])
    setInputValue("")
    setIsLoading(true)

    setTimeout(() => {
      const assistantMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: "assistant",
        content:
          MOCK_RESPONSES[Math.floor(Math.random() * MOCK_RESPONSES.length)],
        time: new Date(),
      }
      setMessages((prev) => [...prev, assistantMessage])
      setIsLoading(false)
    }, 600)
  }, [inputValue, isLoading])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      sendMessage()
    }
  }

  const formatTime = (date: Date) => {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  }

  return (
    <div className="fixed bottom-4 right-4 z-50">
      {!open ? (
        <Button
          onClick={() => setOpen(true)}
          variant="default"
          size="icon-lg"
          className="rounded-full shadow-xl bg-primary hover:bg-primary/90"
          aria-label="Open chat"
        >
          <MessageCircle className="h-5 w-5" />
        </Button>
      ) : (
        <div className="fixed bottom-4 right-4 z-50 w-[360px] h-[480px] max-h-[70vh] flex flex-col rounded-2xl border border-border bg-card shadow-2xl overflow-hidden animate-in slide-in-from-bottom-4 duration-200">
          <div className="flex items-center justify-between border-b border-border bg-card px-4 py-3">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/20">
                <MessageCircle className="h-4 w-4 text-primary" />
              </div>
              <div>
                <p className="text-sm font-semibold text-foreground">ChannelSync Assistant</p>
                <p className="text-xs text-muted-foreground">AI-powered support</p>
              </div>
            </div>
            <Button
              onClick={() => setOpen(false)}
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground hover:text-foreground"
              aria-label="Close chat"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          <MessageScrollerProvider>
            <MessageScroller className="flex-1 min-h-0">
              <MessageScrollerViewport>
                <MessageScrollerContent>
                  {messages.map((msg) => (
                    <MessageScrollerItem
                      key={msg.id}
                      scrollAnchor={msg.role === "user"}
                    >
                      <MessageGroup>
                        <Message align={msg.role === "user" ? "end" : "start"}>
                          {msg.role === "assistant" && (
                            <MessageAvatar>
                              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/20">
                                <MessageCircle className="h-4 w-4 text-primary" />
                              </div>
                            </MessageAvatar>
                          )}
                          <MessageContent>
                            <Bubble
                              variant={
                                msg.role === "user" ? "default" : "muted"
                              }
                              align={
                                msg.role === "user" ? "end" : "start"
                              }
                            >
                              <BubbleContent>
                                <p className="whitespace-pre-wrap">{msg.content}</p>
                              </BubbleContent>
                            </Bubble>
                            <MessageFooter>
                              <span className="text-xs text-muted-foreground">
                                {formatTime(msg.time)}
                              </span>
                            </MessageFooter>
                          </MessageContent>
                        </Message>
                      </MessageGroup>
                    </MessageScrollerItem>
                  ))}
                  {isLoading && (
                    <MessageScrollerItem>
                      <MessageGroup>
                        <Message align="start">
                          <MessageAvatar>
                            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/20">
                              <MessageCircle className="h-4 w-4 text-primary" />
                            </div>
                          </MessageAvatar>
                          <MessageContent>
                            <Bubble variant="muted" align="start">
                              <BubbleContent className="flex items-center gap-2">
                                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                                <span className="text-sm text-muted-foreground">Thinking...</span>
                              </BubbleContent>
                            </Bubble>
                          </MessageContent>
                        </Message>
                      </MessageGroup>
                    </MessageScrollerItem>
                  )}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton direction="end" />
            </MessageScroller>
          </MessageScrollerProvider>

          <div className="border-t border-border bg-card p-3">
            <form
              onSubmit={(e) => {
                e.preventDefault()
                sendMessage()
              }}
              className="flex items-center gap-2"
            >
              <Input
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Type a message..."
                className="flex-1 min-w-0"
                disabled={isLoading}
                aria-label="Chat input"
              />
              <Button
                type="submit"
                size="icon-sm"
                disabled={!inputValue.trim() || isLoading}
                className="text-primary hover:bg-primary/10"
                aria-label="Send message"
              >
                {isLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
              </Button>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}