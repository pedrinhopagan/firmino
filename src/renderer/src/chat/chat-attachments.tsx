import { XMarkIcon } from "@heroicons/react/16/solid"
import { useEffect, useRef, useState } from "react"
import type { MessageImageMimeType, MessageImageUpload } from "@src/shared/conversation"
import { ChatImage } from "./chat-image"

const acceptedMimeTypes: readonly MessageImageMimeType[] = ["image/png", "image/jpeg", "image/gif", "image/webp"]
const maxImageCount = 10
const maxImageBytes = 20 * 1024 * 1024
const base64ChunkSize = 0x8000

export const messageImageAccept = acceptedMimeTypes.join(",")

export interface DraftImage extends MessageImageUpload {
  id: string
  url: string
  name: string
}

function isValidImage(file: File): file is File & { type: MessageImageMimeType } {
  return acceptedMimeTypes.some((mimeType) => mimeType === file.type) && file.size > 0 && file.size <= maxImageBytes
}

async function encodeBase64(file: Blob) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ""

  for (let offset = 0; offset < bytes.length; offset += base64ChunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + base64ChunkSize))
  }

  return btoa(binary)
}

export function extractImageFiles(dataTransfer: Pick<DataTransfer, "files" | "items">) {
  const direct = Array.from(dataTransfer.files)

  if (direct.length > 0) {
    return direct
  }

  return Array.from(dataTransfer.items).flatMap((item) => {
    if (item.kind !== "file") {
      return []
    }

    const file = item.getAsFile()

    if (!file) {
      return []
    }

    return [file]
  })
}

async function readDraftImages(files: Iterable<File>, existingCount: number): Promise<{ images: DraftImage[]; error?: string }> {
  const incoming = Array.from(files)
  const valid = incoming.filter(isValidImage)
  const skipped = incoming.length - valid.length
  const available = Math.max(0, maxImageCount - existingCount)
  const accepted = valid.slice(0, available)
  const overflow = valid.length - accepted.length
  const images = await Promise.all(accepted.map(async (file): Promise<DraftImage> => ({
    id: crypto.randomUUID(),
    mimeType: file.type,
    data: await encodeBase64(file),
    url: URL.createObjectURL(file),
    name: file.name || "Imagem",
  })))

  if (overflow > 0) {
    return { images, error: `Envie até ${maxImageCount} imagens por mensagem.` }
  }

  if (skipped > 0) {
    return { images, error: "Use imagens PNG, JPEG, GIF ou WebP de até 20 MB." }
  }

  return { images }
}

export function useDraftImages() {
  const [images, setImages] = useState<DraftImage[]>([])
  const [error, setError] = useState<string>()
  const latest = useRef(images)
  latest.current = images

  useEffect(() => () => {
    for (const image of latest.current) {
      URL.revokeObjectURL(image.url)
    }
  }, [])

  async function add(files: Iterable<File>) {
    const result = await readDraftImages(files, latest.current.length)
    setError(result.error)

    if (result.images.length > 0) {
      setImages((current) => [...current, ...result.images])
    }
  }

  function remove(id: string) {
    setError(undefined)
    setImages((current) => {
      const removed = current.find((image) => image.id === id)

      if (removed) {
        URL.revokeObjectURL(removed.url)
      }

      return current.filter((image) => image.id !== id)
    })
  }

  function clear() {
    setError(undefined)
    setImages((current) => {
      for (const image of current) {
        URL.revokeObjectURL(image.url)
      }

      return []
    })
  }

  return { images, error, add, remove, clear }
}

export function ComposerImages({ images, onRemove }: { images: DraftImage[]; onRemove: (id: string) => void }) {
  if (images.length === 0) {
    return null
  }

  return (
    <ul className="m-0 flex list-none flex-wrap gap-2 px-3 pt-2.5">
      {images.map((image, index) => (
        <li key={image.id} className="group relative">
          <ChatImage src={image.url} alt={image.name || `Imagem ${index + 1}`} className="block size-14 rounded-md border object-cover" />
          <button type="button" className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full border bg-popover text-muted-foreground opacity-0 shadow-xs outline-none transition-opacity duration-150 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Remover ${image.name || `imagem ${index + 1}`}`} onClick={() => onRemove(image.id)}>
            <XMarkIcon className="size-3" aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  )
}
