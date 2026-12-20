import type { ClientModule } from 'claude-code'

// The body of a note card on the desktop, and its pressable area: a left click posts the id
// of the note to notes.tsx, which opens the editor.
type CardProps = { id: string; name: string; description: string; tags: string }

const Card: ClientModule<CardProps> = ({ id, name, description, tags }, surface) => {
  surface.onPointer(event => {
    if (event.type === 'up' && event.button === 'left') surface.post({ open: id })
  })
  const { Box, Text } = surface.elements
  return (
    <Box flexDirection="column">
      <Text weight="semibold" wrap="truncate-end">
        {name}
      </Text>
      {/* Three rows at most: a longer description is cut at the bottom of the Box. */}
      <Box height={3} overflow="hidden">
        <Text wrap="wrap">{description || '/'}</Text>
      </Box>
      {tags && <Text dimColor>{tags}</Text>}
    </Box>
  )
}

export default Card
