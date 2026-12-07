import { useEffect, useRef, useState } from 'react'

// Keep a deleted item hidden until the activity list reflects the saved deletion.
export function useUndoDelete(onDelete, activities, delayMs = 4000) {
  const [queue, setQueue] = useState([])
  const [deleteError, setDeleteError] = useState('')
  const timers = useRef(new Map())

  useEffect(() => {
    const completed = new Set(queue.filter(entry => entry.status === 'deleted' &&
      !activities.some(activity => activity.id === entry.id)).map(entry => entry.id))
    if (completed.size) setQueue(current => current.filter(entry => !completed.has(entry.id)))
  }, [activities, queue])

  function setStatus(id, status) {
    setQueue(current => current.map(entry => entry.id === id ? { ...entry, status } : entry))
  }

  function requestDelete(id, label) {
    if (timers.current.has(id) || queue.some(entry => entry.id === id)) return
    setDeleteError('')
    const timeoutId = setTimeout(async () => {
      timers.current.delete(id)
      setStatus(id, 'saving')
      try {
        await onDelete(id)
        setStatus(id, 'deleted')
      } catch {
        setDeleteError(`Could not delete ${label}. Try again.`)
        setQueue(current => current.filter(entry => entry.id !== id))
      }
    }, delayMs)
    timers.current.set(id, timeoutId)
    setQueue(current => [...current, { id, label, status: 'queued' }])
  }

  function undo(id) {
    if (!timers.current.has(id)) return
    clearTimeout(timers.current.get(id))
    timers.current.delete(id)
    setQueue(current => current.filter(entry => entry.id !== id))
  }

  const pendingIds = new Set(queue.map(entry => entry.id))
  return { requestDelete, undo, queue: queue.filter(entry => entry.status !== 'deleted'), pendingIds, deleteError }
}
